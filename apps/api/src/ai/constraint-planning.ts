import { randomUUID } from "node:crypto";
import type { ComputedRoute, LocationResult, TripProposal } from "@gosmart/shared";
import type { ConversationState, DraftPlace } from "./agent-contracts.js";
import { createEmptyTripIntent, type StructuredConstraint, type StructuredTripIntent } from "./ai.schemas.js";
import { getClock } from "./clock.js";
import { evaluateConstraints, type StopDurationFact } from "./constraint-engine.js";
import { deriveConstraints, mergeConstraints } from "./constraint-normalize.js";
import { parseTimestamp } from "./constraint-parser.js";
import { displayName } from "./location-resolution.js";
import { rankAlternatives, rankingExplanation, type RouteAlternative } from "./route-optimizer.js";
import { isValidTimeZone } from "./time-math.js";

export interface RoutePlan {
  route: ComputedRoute;
  stops: (DraftPlace & { selected: LocationResult })[];
}

export function tripTimezone(origin?: LocationResult | null, destination?: LocationResult | null) {
  const zone = origin?.timezone ?? destination?.timezone ?? "UTC";
  return isValidTimeZone(zone) ? zone : "UTC";
}

function clockAnchor(constraint: StructuredConstraint, timezone: string): Date | null {
  if (!constraint.setAt || constraint.type !== "arrival_deadline" && constraint.type !== "departure_time") return null;
  const setAt = new Date(constraint.setAt);
  const parsed = parseTimestamp(constraint.wording, setAt, timezone);
  return parsed && (parsed.assumedDate || parsed.nextDay) ? setAt : null;
}

/**
 * Resolve clock-time requirements against the moment they were set, using the
 * trip timezone known at evaluation. The returned copies carry ISO wording so
 * the constraint engine does not reinterpret them relative to the current time.
 */
function anchorClockTimes(constraints: StructuredConstraint[], timezone: string): StructuredConstraint[] {
  const departure = constraints.find(constraint => constraint.type === "departure_time");
  return constraints.map(constraint => {
    const setAt = clockAnchor(constraint, timezone);
    if (!setAt) return constraint;
    let reference = setAt;
    if (constraint.type === "arrival_deadline" && departure) {
      const departureBase = clockAnchor(departure, timezone) ?? setAt;
      const planned = parseTimestamp(departure.wording, departureBase, timezone)?.iso ?? departure.timestamp;
      if (planned && Number.isFinite(Date.parse(planned))) reference = new Date(planned);
    }
    const anchored = parseTimestamp(constraint.wording, reference, timezone)!.iso;
    constraint.timestamp = anchored;
    return { ...constraint, wording: anchored, timestamp: anchored };
  });
}

export function evaluatePlans(
  state: ConversationState,
  origin: LocationResult,
  destination: LocationResult,
  plans: RoutePlan[],
  durations: Map<string, StopDurationFact>,
): TripProposal[] {
  const now = getClock().now();
  const timezone = tripTimezone(origin, destination);
  const { draft } = state;
  const baseline = state.baseline ?? (draft.stops.length === 0 ? plans[0]!.route : null);
  const intent: StructuredTripIntent = {
    ...createEmptyTripIntent(),
    origin: { text: draft.origin!.query, strength: "hard" },
    destination: { text: draft.destination!.query, strength: "hard" },
    allowReorder: draft.allowReorder,
    waypoints: draft.stops.map(stop => ({
      location: { text: stop.query, strength: "hard" },
      stopDurationMinutes: stop.minutes,
    })),
  };
  const explicit = mergeConstraints(anchorClockTimes(draft.constraints, timezone), [], now, timezone);
  // Derive visit requirements per stop ID so repeated queries stay distinct.
  const derived = deriveConstraints({
    ...intent,
    waypoints: draft.stops.map(stop => ({
      location: { text: stop.id, strength: "hard" },
      stopDurationMinutes: stop.minutes,
    })),
  }, now, timezone);
  intent.constraints = [...explicit, ...derived].map(constraint => {
    if (constraint.type === "required_stop_duration") return constraint;
    if (constraint.type === "required_stop_order") {
      return { ...constraint, wording: draft.stops.map(stop => stop.query).join(" → ") };
    }
    const target = [draft.origin, draft.destination, ...draft.stops].find(place => place?.id === constraint.target);
    if (!target) return constraint;
    return { ...constraint, target: target.query, wording: constraint.type === "required_stop" ? target.query : constraint.wording };
  });

  const evaluated = plans.map(({ route, stops }, index) => {
    const waypoints = stops.map(stop => stop.selected);
    const stopDurations = stops.map(stop => ({
      ...durations.get(stop.id)!,
      name: displayName(stop.selected),
    }));
    // Use the stop ID for duration matching, including repeated visits to
    // the same business. Keep verified names in the public proposal.
    const evaluation = evaluateConstraints({
      intent: {
        ...intent,
        waypoints: stops.map(stop => intent.waypoints[draft.stops.findIndex(place => place.id === stop.id)]!),
      },
      origin, destination, waypoints, route, timezone,
      stopDurations: stopDurations.map((duration, i) => ({ ...duration, name: stops[i]!.id })),
      baselineRoute: baseline,
      clock: { now: () => now },
      verifiedOrder: draft.stops.map(stop => stop.selected!.id),
      alternativesEvaluated: plans.length,
    });
    const alternative: RouteAlternative = {
      id: String(index), origin, destination, waypoints, route, evaluation,
      extraDistanceMeters: route.distanceMeters - (baseline?.distanceMeters ?? 0),
      extraDurationSeconds: route.durationSeconds - (baseline?.durationSeconds ?? 0),
    };
    return { alternative, stopDurations };
  });
  const ranked = rankAlternatives(evaluated.map(item => item.alternative), intent.constraints);
  // Keep the requested route visible, even when a different route meets more constraints.
  const primary = evaluated[0]!.alternative;
  const ordered = [primary, ...ranked.filter(item => item !== primary)];
  return ordered.map(item => {
    const { route, waypoints, evaluation } = item;
    const { stopDurations } = evaluated[Number(item.id)]!;
    const assumptions = [...evaluation.assumptions];
    for (const stop of stopDurations) {
      if (stop.isEstimate) assumptions.push(`Stop duration at ${stop.name} is an estimate of ${stop.durationSeconds / 60} minutes.`);
    }
    const ranking = item === ranked[0] ? rankingExplanation(item, ranked) : null;
    return {
      proposalId: randomUUID(),
      revision: state.revision + 1,
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      origin: { ...origin, estimatedStopDurationSeconds: 0 },
      destination: { ...destination, estimatedStopDurationSeconds: 0 },
      waypoints: waypoints.map((place, index) => ({
        ...place, estimatedStopDurationSeconds: stopDurations[index]!.durationSeconds,
      })),
      route,
      totalDistanceMeters: route.distanceMeters,
      estimatedDrivingDurationSeconds: route.durationSeconds,
      estimatedStopDurationSeconds: evaluation.stopDurationSeconds,
      estimatedTripDurationSeconds: evaluation.tripDurationSeconds,
      departureAt: evaluation.departureAt,
      estimatedArrivalAt: evaluation.arrivalAt,
      timezone: evaluation.timezone,
      detourDistanceMeters: evaluation.detourDistanceMeters,
      detourDurationSeconds: evaluation.detourDurationSeconds,
      stopDurations,
      constraintEvaluations: evaluation.evaluations,
      conflicts: evaluation.conflicts,
      feasibility: evaluation.feasibility,
      canConfirm: evaluation.canConfirm,
      requiresUnknownAcknowledgement: evaluation.requiresUnknownAcknowledgement,
      rankingExplanation: ranking,
      arrivalDeadlineAt: evaluation.arrivalDeadlineAt,
      assumptions,
      unresolvedConstraints: evaluation.evaluations
        .filter(item => item.status === "unknown" || item.status === "violated")
        .map(item => `${item.strength}: ${item.explanation}`),
      explanation: evaluation.conflicts[0]?.explanation ?? ranking ?? "Verified route for the requested stops.",
    };
  });
}
