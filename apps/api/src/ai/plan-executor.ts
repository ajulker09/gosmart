import type { ComputedRoute, LocationResult } from "@gosmart/shared";
import type { IntentExtraction, StructuredTripIntent } from "./ai.schemas.js";
import type { ExecutionPlanStep, ValidatedExecutionPlan } from "./execution-plan.js";
import {
  displayName,
  pickDelegatedCandidate,
  rankCandidates,
  resolvedFromCandidate,
  type LocationField,
  type PendingClarification,
  type ResolvedLocation,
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
  nearby: LocationResult[];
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
}): Promise<PlanExecutionState> {
  const state: PlanExecutionState = {
    locations: [...options.locations],
    route: null,
    nearby: [],
    assumptions: [],
    clarification: null,
    failures: [],
    completedStepIds: [],
  };

  for (const step of options.validated.orderedSteps) {
    if (state.clarification) break;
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
      const result = await executeTool(options.runtime, "estimate_stop_duration", {
        placeName: step.arguments.placeName,
        category: step.arguments.category,
        requestedMinutes: step.arguments.requestedMinutes,
      });
      recordToolResult(step, result, state);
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
    previous && previous.query === query ? previous : undefined,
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

  const proximity = field === "origin"
    ? options.currentLocation
    : findLocation(state.locations, "origin")?.selected ?? options.currentLocation;
  const result = await executeTool(options.runtime, "geocode_place", {
    query: step.arguments.query ?? query,
    limit: step.arguments.limit ?? 5,
    ...(proximity ? { proximity: { latitude: proximity.latitude, longitude: proximity.longitude } } : {}),
  });
  if (!recordToolResult(step, result, state)) return;

  const interpreted = finishGeocode(
    field,
    query,
    asCandidates(result),
    proximity,
    geographicContext(state.locations, options.currentLocation, field),
    options.pendingClarification,
    field === "origin" ? options.intent.destination?.text ?? null : options.intent.origin?.text ?? null,
  );
  state.locations = upsertLocation(state.locations, interpreted.location);
  if (interpreted.assumption) state.assumptions.push(interpreted.assumption);
  if (interpreted.clarification) {
    state.clarification = { field, question: interpreted.clarification, status: interpreted.location.status };
  }
  state.completedStepIds.push(step.id);
}

async function executeNearbyStep(
  step: ExecutionPlanStep,
  options: {
    runtime: ToolRuntime;
    intent: StructuredTripIntent;
    currentLocation: LocationResult | null;
  },
  state: PlanExecutionState,
): Promise<void> {
  const samples = step.arguments.proximityFrom === "route_sample" && state.route
    ? sampleRoutePoints(state.route, 3)
    : [coordinateFor(step.arguments.proximityFrom, state.locations, options.currentLocation, state.route)].filter(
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
  for (const sample of samples) {
    const result = await executeTool(options.runtime, "search_nearby_places", {
      query: step.arguments.query,
      latitude: sample.latitude,
      longitude: sample.longitude,
      limit: step.arguments.limit ?? 5,
    });
    if (!recordToolResult(step, result, state)) return;
    for (const candidate of asCandidates(result)) unique.set(candidate.id, candidate);
  }
  state.nearby = [...unique.values()];
  const origin = findLocation(state.locations, "origin")?.selected ?? options.currentLocation;
  const ranked = rankCandidates(step.arguments.query ?? "", state.nearby, origin);
  if (ranked.length === 0) {
    state.failures.push({
      stepId: step.id,
      tool: step.tool,
      code: "not_found",
      message: `No verified places matched "${step.arguments.query}".`,
      retryable: true,
    });
    return;
  }

  let chosen = pickDelegatedCandidate(ranked, "closest");
  const destination = findLocation(state.locations, "destination")?.selected ?? null;
  if (step.arguments.searchMode === "along_route" && origin && destination && state.route) {
    let best: { location: LocationResult; extra: number } | null = null;
    for (const candidate of ranked.slice(0, MAX_ALONG_ROUTE_EVALUATIONS)) {
      const evaluated = await executeTool(options.runtime, "compute_route", {
        origin: { latitude: origin.latitude, longitude: origin.longitude },
        destination: { latitude: destination.latitude, longitude: destination.longitude },
        waypoints: [
          ...options.intent.waypoints
            .map((_, index) => findLocation(state.locations, `waypoint:${index}`)?.selected)
            .filter((location): location is LocationResult => Boolean(location)),
          candidate.location,
        ].map((location) => ({ latitude: location.latitude, longitude: location.longitude })),
      });
      const route = asRoute(evaluated);
      if (!route) continue;
      const extra = route.distanceMeters - state.route.distanceMeters;
      if (!best || extra < best.extra) best = { location: candidate.location, extra };
    }
    if (best) chosen = ranked.find((candidate) => candidate.location.id === best?.location.id) ?? chosen;
  }

  if (!chosen) {
    state.failures.push({
      stepId: step.id,
      tool: step.tool,
      code: "not_found",
      message: `No suitable ${step.arguments.query} was verified.`,
      retryable: true,
    });
    return;
  }

  const role = options.intent.destination && step.arguments.searchMode !== "along_route" &&
    options.intent.destination.text === step.arguments.query
    ? "destination"
    : "waypoint";
  const field: LocationField = role === "destination"
    ? "destination"
    : `waypoint:${Math.max(0, options.intent.waypoints.findIndex((waypoint) => waypoint.location.text === step.arguments.query))}`;
  state.locations = upsertLocation(
    state.locations,
    resolvedFromCandidate(field, step.arguments.query ?? chosen.location.label, chosen, ranked),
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
  const waypoints = step.arguments.includeWaypoints === false
    ? []
    : options.intent.waypoints
        .map((_, index) => findLocation(state.locations, `waypoint:${index}`)?.selected)
        .filter((location): location is LocationResult => Boolean(location));
  const result = await executeTool(options.runtime, "compute_route", {
    origin: { latitude: origin.latitude, longitude: origin.longitude },
    destination: { latitude: destination.latitude, longitude: destination.longitude },
    waypoints: waypoints.map((waypoint) => ({
      latitude: waypoint.latitude,
      longitude: waypoint.longitude,
    })),
  });
  if (!recordToolResult(step, result, state)) return;
  state.route = asRoute(result);
  if (!state.route) {
    state.failures.push({
      stepId: step.id,
      tool: step.tool,
      code: "invalid_route",
      message: "The routing tool returned an unusable result.",
      retryable: true,
    });
    return;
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
