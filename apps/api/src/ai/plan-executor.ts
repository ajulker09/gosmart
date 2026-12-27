import type { ComputedRoute, LocationResult } from "@gosmart/shared";
import type { IntentExtraction, StructuredTripIntent } from "./ai.schemas.js";
import type { ExecutionPlanStep, ValidatedExecutionPlan } from "./execution-plan.js";
import { selectionDecision } from "./clarification-policy.js";
import {
  clarificationForCandidates,
  dedupeCandidates,
  displayName,
  pickDelegatedCandidate,
  rankCandidates,
  resolvedFromCandidate,
  type LocationField,
  type PendingClarification,
  type ResolvedLocation,
  type StoredCandidate,
} from "./location-resolution.js";
import {
  MAX_ALONG_ROUTE_EVALUATIONS,
  asCandidates,
  asRoute,
  executeTool,
  findLocation,
  finishGeocode,
  geographicContext,
  locationUnchanged,
  reuseNamedLocation,
  sampleRoutePoints,
  upsertLocation,
  type ToolRuntime,
} from "./trip-planner.js";
import type { ToolResult } from "./tool-registry.js";

export interface PlanFailure {
  stepId: string | null;
  tool: string | null;
  code: string;
  message: string;
  retryable: boolean;
}

export interface PlanExecutionState {
  locations: ResolvedLocation[];
  route: ComputedRoute | null;
  proposalRoute: ComputedRoute | null;
  baselineRoute: ComputedRoute | null;
  nearby: LocationResult[];
  candidateRoutes: Array<{ location: LocationResult; route: ComputedRoute }>;
  stopEstimates: Array<{ placeName: string; estimatedMinutes: number; isEstimate: boolean }>;
  assumptions: string[];
  clarification: { field: LocationField; question: string; status: ResolvedLocation["status"] } | null;
  failures: PlanFailure[];
  completedStepIds: string[];
}

function fieldFromStep(step: ExecutionPlanStep): LocationField {
  if (step.arguments.field === "waypoint") {
    return `waypoint:${step.arguments.waypointIndex ?? 0}`;
  }
  return step.arguments.field ?? "destination";
}

function queryForField(intent: StructuredTripIntent, field: LocationField, fallback: string): string {
  if (field === "origin") return intent.origin?.text ?? fallback;
  if (field === "destination") return intent.destination?.text ?? fallback;
  const index = Number(field.split(":")[1] ?? "0");
  return intent.waypoints[index]?.location.text ?? fallback;
}

function coordinateFor(
  source: ExecutionPlanStep["arguments"]["proximityFrom"],
  locations: ResolvedLocation[],
  currentLocation: LocationResult | null,
  route: ComputedRoute | null,
): { latitude: number; longitude: number } | null {
  if (source === "current_location") return currentLocation;
  if (source === "origin") return findLocation(locations, "origin")?.selected ?? currentLocation;
  if (source === "destination") return findLocation(locations, "destination")?.selected ?? null;
  if (source === "route_sample" && route) {
    return sampleRoutePoints(route, 1)[0] ?? null;
  }
  return null;
}

export async function executeValidatedPlan(options: {
  validated: ValidatedExecutionPlan;
  runtime: ToolRuntime;
  intent: StructuredTripIntent;
  extraction: IntentExtraction;
  message: string;
  locations: ResolvedLocation[];
  currentLocation: LocationResult | null;
  pendingClarification: PendingClarification | null;
  checkpoint?: (locations: ResolvedLocation[]) => void;
}): Promise<PlanExecutionState> {
  const state: PlanExecutionState = {
    locations: [...options.locations],
    route: null,
    proposalRoute: null,
    baselineRoute: null,
    nearby: [],
    candidateRoutes: [],
    stopEstimates: [],
    assumptions: [],
    clarification: null,
    failures: [],
    completedStepIds: [],
  };

  const steps = options.validated.orderedSteps;
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index]!;
    if (index > 0) options.checkpoint?.(state.locations);
    if (state.clarification) break;
    options.runtime.budget?.remaining();
    // Resolve distinct, independent named fields against the same context.
    // Merge in plan order so competing clarifications cannot race.
    if (step.tool === "geocode_place" && !options.pendingClarification) {
      const batch: ExecutionPlanStep[] = [];
      const fields = new Set<LocationField>();
      for (const next of steps.slice(index, index + 3)) {
        if (next.tool !== "geocode_place" || fields.has(fieldFromStep(next)) ||
          next.dependsOn.some(id => !state.completedStepIds.includes(id))) break;
        fields.add(fieldFromStep(next));
        batch.push(next);
      }
      if (batch.length > 1) {
        const results = await Promise.all(batch.map(async next => {
          const local: PlanExecutionState = {
            ...state, locations: [...state.locations], assumptions: [], failures: [], completedStepIds: [],
          };
          await executeGeocodeStep(next, options, local);
          return local;
        }));
        results.forEach((local, i) => {
          const location = findLocation(local.locations, fieldFromStep(batch[i]!));
          if (location) state.locations = upsertLocation(state.locations, location);
          state.clarification ??= local.clarification;
          state.failures.push(...local.failures);
          state.assumptions.push(...local.assumptions);
          state.completedStepIds.push(...local.completedStepIds);
        });
        index += batch.length - 1;
        if (state.clarification) break;
        continue;
      }
    }
    const unmet = step.dependsOn.filter((dependency) => !state.completedStepIds.includes(dependency));
    if (unmet.length > 0) {
      state.failures.push({
        stepId: step.id,
        tool: step.tool,
        code: "dependency_failed",
        message: `Step ${step.id} depends on unfinished steps: ${unmet.join(", ")}`,
        retryable: true,
      });
      continue;
    }

    if (step.tool === "geocode_place") {
      await executeGeocodeStep(step, options, state);
      continue;
    }
    if (step.tool === "search_nearby_places") {
      await executeNearbyStep(step, options, state);
      continue;
    }
    if (step.tool === "compute_route") {
      await executeRouteStep(step, options, state);
      continue;
    }
    if (step.tool === "estimate_stop_duration") {
      const waypoint = options.intent.waypoints[step.arguments.waypointIndex ?? 0] ?? options.intent.waypoints[0];
      const placeName = step.arguments.placeName ?? waypoint?.location.text ?? null;
      const category = step.arguments.category ?? waypoint?.location.text ?? null;
      const requestedMinutes = step.arguments.requestedMinutes ?? waypoint?.stopDurationMinutes ?? null;
      if (!placeName || !category) {
        state.failures.push({
          stepId: step.id,
          tool: step.tool,
          code: "invalid_arguments",
          message: "Stop-duration estimates require a place name and category.",
          retryable: true,
        });
        continue;
      }
      const result = await executeTool(options.runtime, "estimate_stop_duration", {
        placeName,
        category,
        requestedMinutes,
      });
      if (!recordToolResult(step, result, state)) continue;
      if (result.success && typeof result.data === "object" && result.data !== null && "estimatedMinutes" in result.data) {
        const data = result.data as { estimatedMinutes: number; isEstimate: boolean };
        state.stopEstimates.push({
          placeName,
          estimatedMinutes: data.estimatedMinutes,
          isEstimate: requestedMinutes === null,
        });
      }
      state.completedStepIds.push(step.id);
      continue;
    }
    if (step.tool === "evaluate_constraints" || step.tool === "compare_alternatives") {
      state.completedStepIds.push(step.id);
    }
  }

  return state;
}

async function executeGeocodeStep(
  step: ExecutionPlanStep,
  options: {
    runtime: ToolRuntime;
    intent: StructuredTripIntent;
    extraction: IntentExtraction;
    message: string;
    currentLocation: LocationResult | null;
    pendingClarification: PendingClarification | null;
  },
  state: PlanExecutionState,
): Promise<void> {
  const field = fieldFromStep(step);
  const query = queryForField(options.intent, field, step.arguments.query ?? "");
  const previous = findLocation(state.locations, field);
  if (locationUnchanged(previous, query)) {
    state.completedStepIds.push(step.id);
    return;
  }

  const reused = reuseNamedLocation(
    field,
    query,
    previous && (previous.query === query || previous.status === "ambiguous") ? previous : undefined,
    options.extraction,
    options.message,
    options.pendingClarification,
  );
  if (reused) {
    state.locations = upsertLocation(state.locations, reused.location);
    if (reused.assumption) state.assumptions.push(reused.assumption);
    if (reused.clarification) {
      state.clarification = { field, question: reused.clarification, status: reused.location.status };
    }
    state.completedStepIds.push(step.id);
    return;
  }

  const proximity = step.arguments.proximityFrom === "none" ? null : field === "origin"
    ? options.currentLocation
    : findLocation(state.locations, "origin")?.selected ?? options.currentLocation;
  const result = await executeTool(options.runtime, "geocode_place", {
    query: step.arguments.query ?? query,
    limit: step.arguments.limit ?? 5,
    ...(proximity ? { proximity: { latitude: proximity.latitude, longitude: proximity.longitude } } : {}),
  });
  if (!recordToolResult(step, result, state)) return;

  const decision = selectionDecision(options.extraction, options.intent, field);
  const interpreted = finishGeocode(
    field,
    query,
    asCandidates(result),
    proximity,
    geographicContext(state.locations, options.currentLocation, field),
    options.pendingClarification,
    field === "origin" ? options.intent.destination?.text ?? null : options.intent.origin?.text ?? null,
    { allowAutoSelect: field === "origin" ? true : decision.authorized, offerClosest: true },
  );
  state.locations = upsertLocation(state.locations, interpreted.location);
  if (interpreted.assumption) state.assumptions.push(interpreted.assumption);
  if (interpreted.clarification) {
    state.clarification = { field, question: interpreted.clarification, status: interpreted.location.status };
  }
  state.completedStepIds.push(step.id);
}

function nearbyField(
  step: ExecutionPlanStep,
  intent: StructuredTripIntent,
  extraction: IntentExtraction,
): { field: LocationField; role: "destination" | "waypoint" } {
  const searchText = step.arguments.query ?? step.arguments.category ?? "";
  const destinationSearch = step.arguments.field === "destination" ||
    (step.arguments.field !== "waypoint" && (
      extraction.placeSearch?.role === "destination" ||
      Boolean(intent.destination && (
        intent.destination.text === searchText ||
        intent.destination.text.includes(searchText) ||
        searchText.includes(intent.destination.text)
      ))
    ));
  if (destinationSearch && step.arguments.searchMode !== "along_route") {
    return { field: "destination", role: "destination" };
  }
  const field: LocationField = `waypoint:${step.arguments.waypointIndex ?? Math.max(0, intent.waypoints.findIndex((waypoint) => waypoint.location.text === searchText))}`;
  return { field, role: "waypoint" };
}

async function chooseAuthorizedCandidate(
  ranked: StoredCandidate[],
  criteria: "nearest" | "fastest" | "cheapest" | "highest_rated" | "along_route" | "other" | null,
  options: { runtime: ToolRuntime; intent: StructuredTripIntent },
  state: PlanExecutionState,
  origin: LocationResult | null,
): Promise<StoredCandidate | null> {
  if (ranked.length === 0) return null;
  if (criteria === "fastest" && origin) {
    let best: { candidate: StoredCandidate; duration: number } | null = null;
    for (const candidate of ranked.slice(0, MAX_ALONG_ROUTE_EVALUATIONS)) {
      const evaluated = await executeTool(options.runtime, "compute_route", {
        origin: { latitude: origin.latitude, longitude: origin.longitude },
        destination: { latitude: candidate.location.latitude, longitude: candidate.location.longitude },
        waypoints: [],
      });
      const route = asRoute(evaluated);
      if (!route) continue;
      if (!best || route.durationSeconds < best.duration) {
        best = { candidate, duration: route.durationSeconds };
      }
    }
    if (best) return best.candidate;
  }
  return pickDelegatedCandidate(ranked, criteria === "nearest" || criteria === "fastest" ? "closest" : "delegate");
}

async function executeNearbyStep(
  step: ExecutionPlanStep,
  options: {
    runtime: ToolRuntime;
    intent: StructuredTripIntent;
    extraction: IntentExtraction;
    message: string;
    currentLocation: LocationResult | null;
    pendingClarification: PendingClarification | null;
  },
  state: PlanExecutionState,
): Promise<void> {
  const { field, role } = nearbyField(step, options.intent, options.extraction);
  const previous = findLocation(state.locations, field);
  const searchQuery = step.arguments.query ?? step.arguments.category ?? "";
  const query = queryForField(options.intent, field, searchQuery);
  if (previous?.status === "resolved" && (previous.query === query || previous.query === searchQuery)) {
    state.completedStepIds.push(step.id);
    return;
  }
  const reused = reuseNamedLocation(
    field,
    query,
    previous && (
      previous.query === query ||
      previous.query === searchQuery ||
      previous.status === "ambiguous" ||
      options.pendingClarification?.field === field
    )
      ? previous
      : undefined,
    options.extraction,
    options.message,
    options.pendingClarification,
  );
  if (reused) {
    state.locations = upsertLocation(state.locations, reused.location);
    if (reused.assumption) state.assumptions.push(reused.assumption);
    if (reused.clarification) {
      state.clarification = { field, question: reused.clarification, status: reused.location.status };
    } else {
      state.completedStepIds.push(step.id);
    }
    return;
  }

  const searchRoute = state.baselineRoute ?? state.route;
  const samples = step.arguments.proximityFrom === "route_sample" && searchRoute
    ? sampleRoutePoints(searchRoute, 3)
    : [coordinateFor(step.arguments.proximityFrom, state.locations, options.currentLocation, searchRoute)].filter(
        (point): point is { latitude: number; longitude: number } => point !== null,
      );
  if (samples.length === 0) {
    state.failures.push({
      stepId: step.id,
      tool: step.tool,
      code: "missing_proximity",
      message: "Nearby search needs a verified coordinate or route sample.",
      retryable: true,
    });
    return;
  }

  const unique = new Map<string, LocationResult>();
  const searches = await Promise.all(samples.map(sample => executeTool(options.runtime, "search_nearby_places", {
      query: searchQuery,
      latitude: sample.latitude,
      longitude: sample.longitude,
      limit: step.arguments.limit ?? 5,
    })));
  for (const result of searches) {
    if (!recordToolResult(step, result, state)) return;
    for (const candidate of asCandidates(result)) unique.set(candidate.id, candidate);
  }
  state.nearby = dedupeCandidates([...unique.values()]).filter((candidate) =>
    candidate.resultType !== "city" &&
    candidate.resultType !== "county" &&
    candidate.resultType !== "state" &&
    candidate.resultType !== "country" &&
    candidate.resultType !== "suburb",
  );
  const origin = findLocation(state.locations, "origin")?.selected ?? options.currentLocation;
  const ranked = rankCandidates(searchQuery, state.nearby, origin);
  if (ranked.length === 0) {
    state.failures.push({
      stepId: step.id,
      tool: step.tool,
      code: "not_found",
      message: `No verified places matched "${searchQuery}".`,
      retryable: true,
    });
    return;
  }

  const decision = selectionDecision(options.extraction, options.intent, field);
  const alongRoute = step.arguments.searchMode === "along_route";
  const authorized = decision.authorized || (alongRoute && role === "waypoint" &&
    options.intent.waypoints.some(w => w.location.text === query) &&
    options.extraction.placeSearch?.mode === "along_route" &&
    options.extraction.placeSearch.role === "waypoint" &&
    options.extraction.placeSearch.query === query);
  if (!authorized) {
    const repeated = options.pendingClarification?.field === field && options.pendingClarification.askedCount >= 1;
    const question = clarificationForCandidates(field, query, ranked, {
      offerClosest: true,
      unresolved: repeated,
    });
    state.locations = upsertLocation(state.locations, {
      field,
      query,
      status: "ambiguous",
      candidates: ranked,
      selectedCandidateId: null,
      selected: null,
    });
    state.clarification = { field, question, status: "ambiguous" };
    return;
  }

  let chosen = await chooseAuthorizedCandidate(ranked, decision.criteria, options, state, origin);
  const destination = findLocation(state.locations, "destination")?.selected ?? null;
  const baseline = state.baselineRoute ?? state.route;
  if (alongRoute && origin && destination && baseline) {
    let best: { location: LocationResult; extra: number; duration: number } | null = null;
    const minimizeTime = options.intent.constraints.some((constraint) => constraint.type === "minimize_driving_time");
    const candidates = ranked.slice(0, MAX_ALONG_ROUTE_EVALUATIONS);
    const routes = await Promise.all(candidates.map(candidate => executeTool(options.runtime, "compute_route", {
        origin: { latitude: origin.latitude, longitude: origin.longitude },
        destination: { latitude: destination.latitude, longitude: destination.longitude },
        waypoints: [
          ...options.intent.waypoints
            .map((_, index) => field === `waypoint:${index}` ? candidate.location : findLocation(state.locations, `waypoint:${index}`)?.selected)
            .filter((location): location is LocationResult => Boolean(location)),
        ].map((location) => ({ latitude: location.latitude, longitude: location.longitude })),
    })));
    for (const [index, evaluated] of routes.entries()) {
      const candidate = candidates[index]!;
      const route = asRoute(evaluated);
      if (!route) continue;
      state.candidateRoutes.push({ location: candidate.location, route });
      const extra = route.distanceMeters - baseline.distanceMeters;
      const duration = route.durationSeconds - baseline.durationSeconds;
      const better = !best || (minimizeTime ? duration < best.duration || (duration === best.duration && extra < best.extra) : extra < best.extra);
      if (better) best = { location: candidate.location, extra, duration };
    }
    if (best) chosen = ranked.find((candidate) => candidate.location.id === best?.location.id) ?? chosen;
  }

  if (!chosen) {
    state.failures.push({
      stepId: step.id,
      tool: step.tool,
      code: "not_found",
      message: `No suitable ${searchQuery} was verified.`,
      retryable: true,
    });
    return;
  }

  state.locations = upsertLocation(
    state.locations,
    resolvedFromCandidate(field, query, chosen, ranked),
  );
  state.assumptions.push(
    role === "destination"
      ? `I'll use ${displayName(chosen.location)}.`
      : `I'll stop at ${displayName(chosen.location)}.`,
  );
  state.completedStepIds.push(step.id);
}

async function executeRouteStep(
  step: ExecutionPlanStep,
  options: { runtime: ToolRuntime; intent: StructuredTripIntent },
  state: PlanExecutionState,
): Promise<void> {
  const origin = findLocation(state.locations, "origin")?.selected;
  const destination = findLocation(state.locations, "destination")?.selected;
  if (!origin || !destination) {
    state.failures.push({
      stepId: step.id,
      tool: step.tool,
      code: "unresolved_locations",
      message: "A route requires verified origin and destination coordinates.",
      retryable: true,
    });
    return;
  }
  const requiredWaypoints = options.intent.waypoints;
  const waypoints = step.arguments.includeWaypoints === false
    ? []
    : requiredWaypoints
        .map((_, index) => findLocation(state.locations, `waypoint:${index}`)?.selected)
        .filter((location): location is LocationResult => Boolean(location));
  if (
    step.arguments.includeWaypoints !== false &&
    requiredWaypoints.length > 0 &&
    waypoints.length !== requiredWaypoints.length
  ) {
    state.failures.push({
      stepId: step.id,
      tool: step.tool,
      code: "unresolved_locations",
      message: "Required stops must be resolved before calculating the trip route.",
      retryable: true,
    });
    return;
  }
  const result = await executeTool(options.runtime, "compute_route", {
    origin: { latitude: origin.latitude, longitude: origin.longitude },
    destination: { latitude: destination.latitude, longitude: destination.longitude },
    waypoints: waypoints.map((waypoint) => ({
      latitude: waypoint.latitude,
      longitude: waypoint.longitude,
    })),
  });
  if (!recordToolResult(step, result, state)) return;
  const computed = asRoute(result);
  if (!computed) {
    state.failures.push({
      stepId: step.id,
      tool: step.tool,
      code: "invalid_route",
      message: "The routing tool returned an unusable result.",
      retryable: true,
    });
    return;
  }
  state.route = computed;
  if (step.arguments.includeWaypoints === false) {
    state.baselineRoute = computed;
    if (requiredWaypoints.length === 0) state.proposalRoute = computed;
  } else {
    state.proposalRoute = computed;
    if (waypoints.length === 0) state.baselineRoute = computed;
  }
  state.completedStepIds.push(step.id);
}

function recordToolResult(
  step: ExecutionPlanStep,
  result: ToolResult<unknown>,
  state: PlanExecutionState,
): boolean {
  if (result.success) return true;
  state.failures.push({
    stepId: step.id,
    tool: step.tool,
    code: result.error.code,
    message: result.error.message,
    retryable: result.error.retryable,
  });
  return false;
}
