import type { ComputedRoute, LocationResult, TripProposal } from "@gosmart/shared";
import type { StructuredTripIntent } from "./ai.schemas.js";
import { getClock } from "./clock.js";
import {
  contradictoryConstraintIssues,
  evaluateConstraints,
  type ConstraintEngineResult,
  type StopDurationFact,
} from "./constraint-engine.js";
import { normalizeTripConstraints } from "./constraint-normalize.js";
import { executeTool, asRoute, type ToolRuntime } from "./trip-planner.js";
import {
  MAX_ALTERNATIVES,
  rankAlternatives,
  rankingExplanation,
  waypointPermutations,
  type RouteAlternative,
} from "./route-optimizer.js";

const CATEGORY_MINUTES: Array<{ pattern: RegExp; minutes: number }> = [
  { pattern: /gas|fuel|petrol/i, minutes: 10 },
  { pattern: /coffee|cafe|café/i, minutes: 20 },
  { pattern: /restaurant|diner/i, minutes: 60 },
];

export function hasConstraintWork(intent: StructuredTripIntent): boolean {
  return intent.constraints.some((constraint) =>
    constraint.type !== "required_stop" && constraint.type !== "required_stop_order",
  ) || intent.waypoints.some((waypoint) => waypoint.stopDurationMinutes !== null)
    || intent.allowReorder;
}

function estimateMinutes(query: string): number {
  return CATEGORY_MINUTES.find((entry) => entry.pattern.test(query))?.minutes ?? 30;
}

export async function resolveStopDurations(
  runtime: ToolRuntime,
  intent: StructuredTripIntent,
  waypoints: LocationResult[],
  estimates: Array<{ placeName: string; estimatedMinutes: number; isEstimate: boolean }>,
): Promise<{ durations: StopDurationFact[]; assumptions: string[] }> {
  const assumptions: string[] = [];
  const durations: StopDurationFact[] = [];
  for (const [index, waypoint] of waypoints.entries()) {
    const requested = intent.waypoints[index]?.stopDurationMinutes ?? null;
    const name = waypoint.name ?? waypoint.label;
    if (requested !== null) {
      durations.push({ name, durationSeconds: requested * 60, isEstimate: false });
      continue;
    }
    const planned = estimates.find((estimate) =>
      estimate.placeName && (name.toLocaleLowerCase().includes(estimate.placeName.toLocaleLowerCase())
        || estimate.placeName.toLocaleLowerCase().includes((intent.waypoints[index]?.location.text ?? "").toLocaleLowerCase())),
    );
    if (planned) {
      durations.push({
        name,
        durationSeconds: planned.estimatedMinutes * 60,
        isEstimate: planned.isEstimate,
      });
      if (planned.isEstimate) {
        assumptions.push(`Stop duration at ${name} is an estimate of ${planned.estimatedMinutes} minutes.`);
      }
      continue;
    }
    const result = await executeTool(runtime, "estimate_stop_duration", {
      placeName: name,
      category: intent.waypoints[index]?.location.text ?? waypoint.resultType,
      requestedMinutes: null,
    });
    const minutes = result.success && typeof result.data === "object" && result.data !== null && "estimatedMinutes" in result.data
      ? Number((result.data as { estimatedMinutes: number }).estimatedMinutes)
      : estimateMinutes(intent.waypoints[index]?.location.text ?? name);
    durations.push({ name, durationSeconds: minutes * 60, isEstimate: true });
    assumptions.push(`Stop duration at ${name} is an estimate of ${minutes} minutes.`);
  }
  return { durations, assumptions };
}

async function computeRoute(
  runtime: ToolRuntime,
  origin: LocationResult,
  destination: LocationResult,
  waypoints: LocationResult[],
): Promise<ComputedRoute | null> {
  const result = await executeTool(runtime, "compute_route", {
    origin: { latitude: origin.latitude, longitude: origin.longitude },
    destination: { latitude: destination.latitude, longitude: destination.longitude },
    waypoints: waypoints.map((waypoint) => ({ latitude: waypoint.latitude, longitude: waypoint.longitude })),
  });
  return asRoute(result);
}

export async function evaluateTripProposal(options: {
  runtime: ToolRuntime;
  intent: StructuredTripIntent;
  origin: LocationResult;
  destination: LocationResult;
  waypoints: LocationResult[];
  route: ComputedRoute;
  baselineRoute: ComputedRoute | null;
  candidateRoutes: Array<{ location: LocationResult; route: ComputedRoute }>;
  stopEstimates: Array<{ placeName: string; estimatedMinutes: number; isEstimate: boolean }>;
}): Promise<{
  intent: StructuredTripIntent;
  waypoints: LocationResult[];
  route: ComputedRoute;
  evaluation: ConstraintEngineResult;
  assumptions: string[];
  alternativesEvaluated: number;
  alternatives: RouteAlternative[];
  stopDurations: StopDurationFact[];
  baselineRoute: ComputedRoute | null;
}> {
  const timezone = options.origin.timezone ?? options.destination.timezone ?? "UTC";
  const intent = normalizeTripConstraints(options.intent, getClock().now(), timezone);
  const assumptions: string[] = [];
  let baseline = options.baselineRoute;
  if (!baseline && options.waypoints.length > 0) {
    baseline = await computeRoute(options.runtime, options.origin, options.destination, []);
  }
  if (!baseline) baseline = options.waypoints.length === 0 ? options.route : null;

  const optionalIndexes = intent.waypoints
    .map((waypoint, index) => ({ waypoint, index }))
    .filter(({ waypoint }) => waypoint.location.strength === "soft")
    .map(({ index }) => index);
  if (optionalIndexes.length > 0 && options.waypoints.length > 0) {
    const requiredWaypoints = options.waypoints.filter((_, index) => !optionalIndexes.includes(index));
    baseline = await computeRoute(options.runtime, options.origin, options.destination, requiredWaypoints) ?? baseline;
  }

  let selectedWaypoints = options.waypoints;
  let selectedRoute = options.route;
  const { durations, assumptions: stopAssumptions } = await resolveStopDurations(
    options.runtime,
    intent,
    selectedWaypoints,
    options.stopEstimates,
  );
  assumptions.push(...stopAssumptions);

  const alternatives: RouteAlternative[] = [];
  const evaluate = (waypoints: LocationResult[], route: ComputedRoute, stopDurations: StopDurationFact[]) =>
    evaluateConstraints({
      intent,
      origin: options.origin,
      destination: options.destination,
      waypoints,
      route,
      baselineRoute: baseline,
      stopDurations,
      timezone,
      clock: getClock(),
      verifiedOrder: options.waypoints.map(w => w.id),
      alternativesEvaluated: Math.max(alternatives.length, 1),
    });

  const pushAlternative = (
    id: string,
    waypoints: LocationResult[],
    route: ComputedRoute,
    stopDurations: StopDurationFact[],
  ) => {
    const evaluation = evaluate(waypoints, route, stopDurations);
    alternatives.push({
      id,
      origin: options.origin,
      destination: options.destination,
      waypoints,
      route,
      extraDistanceMeters: baseline ? route.distanceMeters - baseline.distanceMeters : 0,
      extraDurationSeconds: baseline ? route.durationSeconds - baseline.durationSeconds : 0,
      evaluation,
    });
  };

  pushAlternative("primary", selectedWaypoints, selectedRoute, durations);

  for (const [index, candidate] of options.candidateRoutes.slice(0, MAX_ALTERNATIVES).entries()) {
    if (options.waypoints.length !== 1 || candidate.location.id === options.waypoints[0]!.id) continue;
    const waypoints = [candidate.location];
    const stopDurations = durations.map((duration, durationIndex) =>
      durationIndex === durations.length - 1
        ? { ...duration, name: candidate.location.name ?? candidate.location.label }
        : duration,
    );
    pushAlternative(`candidate-${index}`, waypoints, candidate.route, stopDurations);
  }

  if (intent.allowReorder && selectedWaypoints.length > 1 && selectedWaypoints.length <= 3) {
    for (const permutation of waypointPermutations(selectedWaypoints).slice(1, MAX_ALTERNATIVES)) {
      const route = await computeRoute(options.runtime, options.origin, options.destination, permutation);
      if (!route) continue;
      const remapped = permutation.map((waypoint) => {
        const originalIndex = selectedWaypoints.findIndex((item) => item.id === waypoint.id);
        return durations[originalIndex] ?? { name: waypoint.name ?? waypoint.label, durationSeconds: 0, isEstimate: true };
      });
      pushAlternative(`order-${permutation.map((item) => item.id).join("-")}`, permutation, route, remapped);
    }
  }

  const ranked = rankAlternatives(alternatives, intent.constraints);
  const selected = ranked[0] ?? alternatives[0]!;
  selectedWaypoints = selected.waypoints;
  selectedRoute = selected.route;
  const selectedResolved = selected.waypoints === options.waypoints
    ? { durations, assumptions }
    : await resolveStopDurations(options.runtime, intent, selected.waypoints, options.stopEstimates);
  const selectedDurations = selectedResolved.durations;
  const evaluation = evaluateConstraints({
    intent,
    origin: options.origin,
    destination: options.destination,
    waypoints: selectedWaypoints,
    route: selectedRoute,
    baselineRoute: baseline,
    stopDurations: selectedDurations,
    timezone,
    clock: getClock(),
    verifiedOrder: options.waypoints.map(w => w.id),
    alternativesEvaluated: alternatives.length,
  });
  evaluation.rankingExplanation = rankingExplanation(selected, ranked);
  evaluation.assumptions = [...evaluation.assumptions, ...assumptions];
  const contradictions = contradictoryConstraintIssues(intent);
  if (contradictions.length > 0) {
    evaluation.conflicts = [...contradictions, ...evaluation.conflicts];
    evaluation.feasibility = "infeasible";
    evaluation.canConfirm = false;
  }
  return {
    intent,
    waypoints: selectedWaypoints,
    route: selectedRoute,
    evaluation,
    assumptions: evaluation.assumptions,
    alternatives: contradictions.length ? [] : ranked.filter(item =>
      item.route !== selectedRoute && item.evaluation.feasibility === "feasible"),
    alternativesEvaluated: ranked.length,
    stopDurations: selectedDurations,
    baselineRoute: baseline,
  };
}

export function applyEvaluationToProposal(
  proposal: TripProposal,
  evaluation: ConstraintEngineResult,
  stopDurations: StopDurationFact[],
  hasConstraints: boolean,
): TripProposal {
  const next: TripProposal = {
    ...proposal,
    estimatedStopDurationSeconds: evaluation.stopDurationSeconds,
    estimatedTripDurationSeconds: evaluation.tripDurationSeconds,
    waypoints: proposal.waypoints.map((waypoint, index) => ({
      ...waypoint,
      estimatedStopDurationSeconds: stopDurations[index]?.durationSeconds ?? waypoint.estimatedStopDurationSeconds,
    })),
  };
  if (!hasConstraints && proposal.waypoints.length === 0) {
    return next;
  }
  return {
    ...next,
    departureAt: evaluation.departureAt,
    estimatedArrivalAt: evaluation.arrivalAt,
    timezone: evaluation.timezone,
    detourDistanceMeters: evaluation.detourDistanceMeters,
    detourDurationSeconds: evaluation.detourDurationSeconds,
    stopDurations: stopDurations.map((stop) => ({
      name: stop.name,
      durationSeconds: stop.durationSeconds,
      isEstimate: stop.isEstimate,
    })),
    constraintEvaluations: evaluation.evaluations,
    conflicts: evaluation.conflicts,
    feasibility: evaluation.feasibility,
    canConfirm: evaluation.canConfirm,
    requiresUnknownAcknowledgement: evaluation.requiresUnknownAcknowledgement,
    rankingExplanation: evaluation.rankingExplanation,
    arrivalDeadlineAt: evaluation.arrivalDeadlineAt,
    assumptions: [...proposal.assumptions, ...evaluation.assumptions.filter((item) => !proposal.assumptions.includes(item))],
    unresolvedConstraints: evaluation.evaluations
      .filter((item) => item.status === "unknown" || item.status === "violated")
      .map((item) => `${item.strength}: ${item.explanation}`),
  };
}
