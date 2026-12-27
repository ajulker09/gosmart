import type {
  ComputedRoute,
  ConstraintConflict,
  ConstraintEvaluation,
  ConstraintStatus,
  LocationResult,
  ProposalFeasibility,
} from "@gosmart/shared";
import type { StructuredConstraint, StructuredTripIntent } from "./ai.schemas.js";
import type { Clock } from "./clock.js";
import { getClock } from "./clock.js";
import { parseMoney, parseTimestamp } from "./constraint-parser.js";
import { evaluateOpeningHours } from "./opening-hours.js";
import {
  addSeconds,
  estimatedArrival,
  formatZonedClock,
  formatZonedDate,
  formatZonedTimestamp,
  getZonedParts,
  isValidTimeZone,
  totalTripDurationSeconds,
} from "./time-math.js";

export interface StopDurationFact {
  name: string;
  durationSeconds: number;
  isEstimate: boolean;
}

export interface KnownCost {
  label: string;
  amount: number;
  currency: string;
}

export interface ConstraintEngineInput {
  intent: StructuredTripIntent;
  origin: LocationResult;
  destination: LocationResult;
  waypoints: LocationResult[];
  route: ComputedRoute;
  baselineRoute: ComputedRoute | null;
  stopDurations: StopDurationFact[];
  knownCosts?: KnownCost[];
  timezone?: string | null;
  clock?: Clock;
  verifiedOrder?: string[];
  optionalStopNames?: string[];
  alternativesEvaluated?: number;
}

export interface ConstraintEngineResult {
  evaluations: ConstraintEvaluation[];
  conflicts: ConstraintConflict[];
  feasibility: ProposalFeasibility;
  canConfirm: boolean;
  requiresUnknownAcknowledgement: boolean;
  departureAt: string;
  arrivalAt: string;
  timezone: string;
  drivingDurationSeconds: number;
  stopDurationSeconds: number;
  waitingDurationSeconds: number;
  tripDurationSeconds: number;
  detourDistanceMeters: number | null;
  detourDurationSeconds: number | null;
  assumptions: string[];
  rankingExplanation: string | null;
  arrivalDeadlineAt: string | null;
}

function metresLabel(value: number): string {
  return `${value} m`;
}

function secondsLabel(value: number): string {
  return `${value} s`;
}

function evaluation(
  constraint: StructuredConstraint,
  status: ConstraintStatus,
  requiredValue: string,
  actualValue: string | null,
  evidence: string[],
  explanation: string,
): ConstraintEvaluation {
  return {
    constraintId: constraint.id,
    constraintType: constraint.type,
    strength: constraint.strength,
    requiredValue,
    actualValue,
    status,
    evidence,
    explanation,
  };
}

function resolveTimezone(input: ConstraintEngineInput): string {
  const candidate = input.timezone ?? input.origin.timezone ?? input.destination.timezone ?? "UTC";
  return isValidTimeZone(candidate) ? candidate : "UTC";
}

function departureInstant(
  constraints: StructuredConstraint[],
  now: Date,
  timezone: string,
  assumptions: string[],
): Date {
  const departure = constraints.find((constraint) => constraint.type === "departure_time");
  if (departure) {
    const parsed = parseTimestamp(departure.wording, now, timezone);
    if (parsed?.iso) return new Date(parsed.iso);
    if (departure.timestamp && Number.isFinite(Date.parse(departure.timestamp))) return new Date(departure.timestamp);
  }
  const deadline = constraints.find((constraint) => constraint.type === "arrival_deadline");
  if (deadline) {
    assumptions.push(`No departure time was given, so I assumed departure now (${formatZonedClock(now, timezone)}).`);
  }
  return now;
}

function arrivalAtStop(
  departure: Date,
  route: ComputedRoute,
  stopIndex: number,
  stopDurations: StopDurationFact[],
  waitingBefore: number,
): Date {
  const driving = route.legs.slice(0, stopIndex + 1).reduce((sum, leg) => sum + leg.durationSeconds, 0)
    || Math.round(route.durationSeconds * ((stopIndex + 1) / Math.max(1, route.legs.length || stopIndex + 1)));
  const previousStops = stopDurations.slice(0, stopIndex).reduce((sum, stop) => sum + stop.durationSeconds, 0);
  return addSeconds(departure, driving + previousStops + waitingBefore);
}

function knownCostTotal(costs: KnownCost[], currency: string | null): { amount: number; currency: string } | null {
  if (costs.length === 0) return null;
  const resolvedCurrency = currency ?? costs[0]!.currency;
  if (costs.some((cost) => cost.currency !== resolvedCurrency)) return null;
  return {
    amount: costs.reduce((sum, cost) => sum + cost.amount, 0),
    currency: resolvedCurrency,
  };
}

function namesMatch(left: string, right: string): boolean {
  const first = left.trim().toLocaleLowerCase();
  const second = right.trim().toLocaleLowerCase();
  return Boolean(first) && Boolean(second) && (first === second || first.includes(second) || second.includes(first));
}

function locationsForConstraint(
  input: ConstraintEngineInput,
  target: string | null,
  fallback: LocationResult[],
): LocationResult[] {
  if (!target) return fallback;
  const matched = input.waypoints.filter((waypoint, index) =>
    namesMatch(waypoint.name ?? waypoint.label, target) ||
    namesMatch(waypoint.label, target) ||
    namesMatch(input.intent.waypoints[index]?.location.text ?? "", target),
  );
  if (matched.length > 0) return matched;
  return input.waypoints.length > 0 ? input.waypoints : fallback;
}

export function evaluateConstraints(input: ConstraintEngineInput): ConstraintEngineResult {
  const clock = input.clock ?? getClock();
  const now = clock.now();
  const timezone = resolveTimezone(input);
  const assumptions: string[] = [];
  const constraints = input.intent.constraints;
  const departure = departureInstant(constraints, now, timezone, assumptions);
  const drivingDurationSeconds = input.route.durationSeconds;
  const stopDurationSeconds = input.stopDurations.reduce((sum, stop) => sum + stop.durationSeconds, 0);
  let waitingDurationSeconds = 0;

  const opening = constraints.filter((constraint) => constraint.type === "opening_hours" && constraint.strength === "hard");
  if (opening.length > 0) {
    input.waypoints.forEach((waypoint, index) => {
      const arrival = arrivalAtStop(departure, input.route, index, input.stopDurations, waitingDurationSeconds);
      const hours = evaluateOpeningHours(
        waypoint.openingHours,
        arrival,
        input.stopDurations[index]?.durationSeconds ?? 0,
        waypoint.timezone ?? timezone,
      );
      if (hours.status === "open" && hours.waitSeconds > 0) {
        waitingDurationSeconds += hours.waitSeconds;
        assumptions.push(
          `Waiting ${Math.round(hours.waitSeconds / 60)} minutes at ${waypoint.name ?? waypoint.label} for opening hours.`,
        );
      }
    });
  }

  const tripDurationSeconds = totalTripDurationSeconds(
    drivingDurationSeconds,
    stopDurationSeconds,
    waitingDurationSeconds,
  );
  const arrival = estimatedArrival(departure, tripDurationSeconds);
  const detourDistanceMeters = input.baselineRoute
    ? input.route.distanceMeters - input.baselineRoute.distanceMeters
    : null;
  const detourDurationSeconds = input.baselineRoute
    ? input.route.durationSeconds - input.baselineRoute.durationSeconds
    : null;

  const evaluations: ConstraintEvaluation[] = [];
  for (const constraint of constraints) {
    evaluations.push(
      evaluateOne(constraint, {
        input,
        departure,
        arrival,
        timezone,
        tripDurationSeconds,
        detourDistanceMeters,
        detourDurationSeconds,
        waitingDurationSeconds,
        stopDurationSeconds,
      }),
    );
  }

  const hard = evaluations.filter((item) => item.strength === "hard" && item.status !== "not_applicable");
  const violated = hard.filter((item) => item.status === "violated");
  const unknown = hard.filter((item) => item.status === "unknown");
  const feasibility: ProposalFeasibility = violated.length > 0
    ? "infeasible"
    : unknown.length > 0
      ? "unknown"
      : "feasible";
  const conflicts = violated.map((item) => ({
    constraintId: item.constraintId,
    constraintType: item.constraintType,
    explanation: item.explanation,
    alternatives: conflictAlternatives(item),
  }));

  return {
    evaluations,
    conflicts,
    feasibility,
    canConfirm: feasibility === "feasible",
    requiresUnknownAcknowledgement: feasibility === "unknown",
    departureAt: departure.toISOString(),
    arrivalAt: arrival.toISOString(),
    timezone,
    drivingDurationSeconds,
    stopDurationSeconds,
    waitingDurationSeconds,
    tripDurationSeconds,
    detourDistanceMeters,
    detourDurationSeconds,
    assumptions,
    rankingExplanation: null,
    arrivalDeadlineAt: deadlineTimestamp(constraints, departure, timezone),
  };
}

function deadlineTimestamp(
  constraints: StructuredConstraint[],
  departure: Date,
  timezone: string,
): string | null {
  const deadline = constraints.find((constraint) => constraint.type === "arrival_deadline");
  if (!deadline) return null;
  const parsed = parseTimestamp(deadline.wording, departure, timezone);
  return parsed?.iso ?? (deadline.timestamp && Number.isFinite(Date.parse(deadline.timestamp)) ? deadline.timestamp : null);
}

function conflictAlternatives(item: ConstraintEvaluation): string[] {
  if (item.constraintType === "arrival_deadline") {
    return ["Leave earlier if possible.", "Accept a later arrival."];
  }
  if (item.constraintType.startsWith("maximum_detour")) {
    return ["Choose a closer stop.", "Increase the detour limit.", "Skip the optional stop."];
  }
  if (item.constraintType === "fuel_range") {
    return ["Choose a closer fuel stop.", "Update the remaining driving range."];
  }
  if (item.constraintType === "opening_hours") {
    return ["Choose a later arrival or another open location.", "Remove the closed stop."];
  }
  if (item.constraintType === "maximum_budget") {
    return ["Provide verified prices.", "Increase the budget.", "Choose a lower-cost option."];
  }
  return ["Change the conflicting requirement.", "Remove an optional stop."];
}

function evaluateOne(
  constraint: StructuredConstraint,
  context: {
    input: ConstraintEngineInput;
    departure: Date;
    arrival: Date;
    timezone: string;
    tripDurationSeconds: number;
    detourDistanceMeters: number | null;
    detourDurationSeconds: number | null;
    waitingDurationSeconds: number;
    stopDurationSeconds: number;
  },
): ConstraintEvaluation {
  const { input, departure, arrival, timezone } = context;
  if (constraint.type === "arrival_deadline") {
    const parsed = parseTimestamp(constraint.wording, departure, timezone);
    const deadlineIso = parsed?.iso ?? (constraint.timestamp && Number.isFinite(Date.parse(constraint.timestamp)) ? constraint.timestamp : null);
    if (!deadlineIso) {
      return evaluation(constraint, "unknown", constraint.wording, null, [], "The arrival deadline could not be interpreted as a timestamp.");
    }
    const deadline = new Date(deadlineIso);
    const actual = formatZonedClock(arrival, timezone);
    const arrivalParts = getZonedParts(arrival, timezone);
    const deadlineParts = getZonedParts(deadline, timezone);
    const sameDay = arrivalParts.year === deadlineParts.year
      && arrivalParts.month === deadlineParts.month
      && arrivalParts.day === deadlineParts.day;
    const required = sameDay
      ? formatZonedClock(deadline, timezone)
      : `${formatZonedClock(deadline, timezone)} on ${formatZonedDate(deadline, timezone)}`;
    const status = arrival.getTime() <= deadline.getTime() ? "satisfied" : "violated";
    return evaluation(
      constraint,
      status,
      required,
      actual,
      [
        `departure=${departure.toISOString()}`,
        `driving=${input.route.durationSeconds}s`,
        `stops=${context.stopDurationSeconds}s`,
        `waiting=${context.waitingDurationSeconds}s`,
        `arrival=${arrival.toISOString()}`,
        `deadline=${deadline.toISOString()}`,
      ],
      status === "satisfied"
        ? `Estimated arrival is ${actual}, which meets the ${required} deadline. This is an estimate, not a guarantee.`
        : `Estimated arrival is ${actual}, after the ${required} deadline.`,
    );
  }

  if (constraint.type === "departure_time") {
    const parsed = parseTimestamp(constraint.wording, departure, timezone);
    const departureIso = parsed?.iso ?? constraint.timestamp;
    if (!departureIso) {
      return evaluation(constraint, "unknown", constraint.wording, null, [], "The departure time could not be interpreted.");
    }
    return evaluation(
      constraint,
      "satisfied",
      formatZonedClock(new Date(departureIso), timezone),
      formatZonedClock(departure, timezone),
      [`departure=${departure.toISOString()}`],
      `Departure is planned for ${formatZonedClock(departure, timezone)}.`,
    );
  }

  if (constraint.type === "maximum_duration") {
    if (constraint.durationSeconds === null) {
      return evaluation(constraint, "unknown", constraint.wording, null, [], "The maximum trip duration could not be interpreted.");
    }
    const status = context.tripDurationSeconds <= constraint.durationSeconds ? "satisfied" : "violated";
    return evaluation(
      constraint,
      status,
      secondsLabel(constraint.durationSeconds),
      secondsLabel(context.tripDurationSeconds),
      [`tripDuration=${context.tripDurationSeconds}s`],
      status === "satisfied"
        ? `The estimated trip duration is ${Math.round(context.tripDurationSeconds / 60)} minutes.`
        : `The estimated trip duration is ${Math.round(context.tripDurationSeconds / 60)} minutes, which exceeds the limit.`,
    );
  }

  if (constraint.type === "maximum_detour_distance") {
    if (constraint.distanceMeters === null) {
      return evaluation(constraint, "unknown", constraint.wording, null, [], "The maximum detour distance could not be interpreted.");
    }
    if (context.detourDistanceMeters === null) {
      return evaluation(constraint, "unknown", metresLabel(constraint.distanceMeters), null, [], "A verified baseline route is required to evaluate detour distance.");
    }
    const status = context.detourDistanceMeters <= constraint.distanceMeters ? "satisfied" : "violated";
    return evaluation(
      constraint,
      status,
      metresLabel(constraint.distanceMeters),
      metresLabel(context.detourDistanceMeters),
      [
        `baseline=${input.baselineRoute?.distanceMeters ?? "none"}`,
        `candidate=${input.route.distanceMeters}`,
      ],
      status === "satisfied"
        ? `The extra driving distance is ${context.detourDistanceMeters} metres.`
        : `The extra driving distance is ${context.detourDistanceMeters} metres, which exceeds the limit.`,
    );
  }

  if (constraint.type === "maximum_detour_duration") {
    if (constraint.durationSeconds === null) {
      return evaluation(constraint, "unknown", constraint.wording, null, [], "The maximum detour duration could not be interpreted.");
    }
    if (context.detourDurationSeconds === null) {
      return evaluation(constraint, "unknown", secondsLabel(constraint.durationSeconds), null, [], "A verified baseline route is required to evaluate detour duration.");
    }
    const status = context.detourDurationSeconds <= constraint.durationSeconds ? "satisfied" : "violated";
    return evaluation(
      constraint,
      status,
      secondsLabel(constraint.durationSeconds),
      secondsLabel(context.detourDurationSeconds),
      [
        `baselineDriving=${input.baselineRoute?.durationSeconds ?? "none"}`,
        `candidateDriving=${input.route.durationSeconds}`,
      ],
      status === "satisfied"
        ? `The extra driving time is ${Math.round(context.detourDurationSeconds / 60)} minutes.`
        : `The extra driving time is ${Math.round(context.detourDurationSeconds / 60)} minutes, which exceeds the limit.`,
    );
  }

  if (constraint.type === "maximum_total_detour_duration") {
    if (constraint.durationSeconds === null || input.baselineRoute === null) {
      return evaluation(
        constraint,
        "unknown",
        constraint.wording,
        null,
        [],
        constraint.durationSeconds === null
          ? "The maximum additional trip time could not be interpreted."
          : "A verified baseline route is required to evaluate additional trip time.",
      );
    }
    const extra = input.route.durationSeconds + context.stopDurationSeconds + context.waitingDurationSeconds
      - input.baselineRoute.durationSeconds;
    const status = extra <= constraint.durationSeconds ? "satisfied" : "violated";
    return evaluation(
      constraint,
      status,
      secondsLabel(constraint.durationSeconds),
      secondsLabel(extra),
      [`extraTrip=${extra}s`],
      status === "satisfied"
        ? `The extra trip time including stops is ${Math.round(extra / 60)} minutes.`
        : `The extra trip time including stops is ${Math.round(extra / 60)} minutes, which exceeds the limit.`,
    );
  }

  if (constraint.type === "maximum_budget") {
    if (constraint.amount === null || !constraint.currency) {
      return evaluation(constraint, "unknown", constraint.wording, null, [], "The budget amount or currency could not be interpreted.");
    }
    const costs = [...(input.knownCosts ?? [])];
    for (const preference of input.intent.otherPreferences) {
      const money = parseMoney(preference.value);
      if (money && preference.target) {
        costs.push({ label: preference.target, amount: money.amount, currency: money.currency });
      }
    }
    const total = knownCostTotal(costs, constraint.currency);
    if (!total) {
      return evaluation(
        constraint,
        "unknown",
        `${constraint.amount} ${constraint.currency}`,
        null,
        [],
        "Verified prices are unavailable, so the budget cannot be confirmed.",
      );
    }
    const status = total.amount <= constraint.amount ? "satisfied" : "violated";
    return evaluation(
      constraint,
      status,
      `${constraint.amount} ${constraint.currency}`,
      `${total.amount} ${total.currency}`,
      costs.map((cost) => `${cost.label}:${cost.amount} ${cost.currency}`),
      status === "satisfied"
        ? `Known costs total ${total.amount} ${total.currency}.`
        : `Known costs total ${total.amount} ${total.currency}, which exceeds the budget.`,
    );
  }

  if (constraint.type === "required_stop") {
    const target = constraint.target ?? constraint.wording;
    const found = input.intent.waypoints.some((waypoint, index) => {
      const resolved = input.waypoints[index];
      return Boolean(resolved) && (
        namesMatch(waypoint.location.text, target) ||
        namesMatch(resolved!.name ?? resolved!.label, target) ||
        namesMatch(resolved!.label, target)
      );
    }) || input.waypoints.some((waypoint) =>
      namesMatch(waypoint.name ?? waypoint.label, target) || namesMatch(waypoint.label, target),
    );
    return evaluation(
      constraint,
      found ? "satisfied" : "violated",
      constraint.wording,
      found ? constraint.wording : null,
      input.waypoints.map((waypoint) => waypoint.name ?? waypoint.label),
      found ? `The required stop ${constraint.wording} is included.` : `The required stop ${constraint.wording} is missing.`,
    );
  }

  if (constraint.type === "required_stop_order") {
    if (input.intent.allowReorder) {
      return evaluation(constraint, "not_applicable", constraint.wording, null, [], "Stop reordering was permitted.");
    }
    const expected = input.intent.waypoints.map((waypoint) => waypoint.location.text);
    const actual = input.waypoints.map((waypoint) => waypoint.name ?? waypoint.label);
    const ordered = input.waypoints.length === input.intent.waypoints.length &&
      input.intent.waypoints.every((waypoint, index) => {
        if (input.verifiedOrder) return input.verifiedOrder[index] === input.waypoints[index]?.id;
        const resolved = input.waypoints[index];
        return Boolean(resolved) && (
          namesMatch(waypoint.location.text, resolved!.name ?? resolved!.label) ||
          namesMatch(waypoint.location.text, resolved!.label) ||
          namesMatch(resolved!.name ?? resolved!.label, waypoint.location.text)
        );
      });
    return evaluation(
      constraint,
      ordered ? "satisfied" : "violated",
      expected.join(" → "),
      actual.join(" → "),
      actual,
      ordered ? "Required stops keep the requested order." : "The evaluated route does not keep the required stop order.",
    );
  }

  if (constraint.type === "required_stop_duration" || constraint.type === "prefer_stop_duration") {
    const stop = context.input.stopDurations.find((item) => namesMatch(item.name, constraint.target ?? constraint.wording));
    if (!stop || constraint.durationSeconds === null) {
      return evaluation(constraint, "unknown", constraint.wording, null, [], "The stop duration is not available.");
    }
    if (constraint.type === "prefer_stop_duration") {
      return evaluation(
        constraint,
        "satisfied",
        secondsLabel(constraint.durationSeconds),
        secondsLabel(stop.durationSeconds),
        [`estimate=${stop.isEstimate}`],
        `The planned stop duration is ${Math.round(stop.durationSeconds / 60)} minutes.`,
      );
    }
    const status = stop.durationSeconds === constraint.durationSeconds ? "satisfied" : "violated";
    return evaluation(
      constraint,
      status,
      secondsLabel(constraint.durationSeconds),
      secondsLabel(stop.durationSeconds),
      [`estimate=${stop.isEstimate}`],
      status === "satisfied"
        ? `The required ${Math.round(constraint.durationSeconds / 60)} minute stop is included.`
        : `The planned stop duration does not match the required duration.`,
    );
  }

  if (constraint.type === "accessibility" || constraint.type === "prefer_accessibility") {
    const targets = locationsForConstraint(input, constraint.target, [...input.waypoints, input.destination]);
    if (targets.length === 0) {
      return evaluation(constraint, "unknown", constraint.wording, null, [], "No matching location is available for the accessibility requirement.");
    }
    const evidence = targets.map((location) => `${location.name ?? location.label}:${location.wheelchair ?? "unavailable"}`);
    if (targets.some((location) => !location.wheelchair)) {
      return evaluation(constraint, "unknown", constraint.wording, null, evidence, "Accessibility metadata is unavailable for at least one required location.");
    }
    const inaccessible = targets.filter((location) => /^(no|false)$/i.test(location.wheelchair ?? ""));
    if (inaccessible.length > 0) {
      return evaluation(constraint, "violated", constraint.wording, inaccessible.map((location) => location.wheelchair ?? "").join(", "), evidence, "Verified accessibility metadata does not meet the requirement.");
    }
    return evaluation(constraint, "satisfied", constraint.wording, targets.map((location) => location.wheelchair ?? "").join(", "), evidence, "Verified accessibility metadata meets the requirement.");
  }

  if (constraint.type === "fuel_required") {
    const fuelStop = input.waypoints.some((waypoint) =>
      /fuel|gas|petrol/i.test(`${waypoint.name ?? ""} ${waypoint.label} ${waypoint.resultType}`),
    ) || /fuel|gas|petrol/i.test(input.intent.waypoints.map((waypoint) => waypoint.location.text).join(" "));
    return evaluation(
      constraint,
      fuelStop ? "satisfied" : "violated",
      constraint.wording,
      fuelStop ? "fuel stop present" : null,
      input.waypoints.map((waypoint) => waypoint.label),
      fuelStop ? "A fuel stop is included." : "A required fuel stop is missing.",
    );
  }

  if (constraint.type === "fuel_range") {
    const range = constraint.rangeMeters ?? constraint.distanceMeters;
    if (range === null) {
      return evaluation(constraint, "unknown", constraint.wording, null, [], "Remaining driving range was not provided.");
    }
    const firstLeg = input.route.legs[0]?.distanceMeters ?? input.route.distanceMeters;
    const status = firstLeg <= range ? "satisfied" : "violated";
    return evaluation(
      constraint,
      status,
      metresLabel(range),
      metresLabel(firstLeg),
      [`firstLeg=${firstLeg}m`, `range=${range}m`],
      status === "satisfied"
        ? `The first driving leg is ${firstLeg} metres, within the stated range.`
        : `The first driving leg is ${firstLeg} metres, beyond the stated remaining range.`,
    );
  }

  if (constraint.type === "opening_hours") {
    const targets = locationsForConstraint(
      input,
      constraint.target,
      input.waypoints.length > 0 ? input.waypoints : [input.destination],
    );
    if (targets.length === 0) {
      return evaluation(constraint, "unknown", constraint.wording, null, [], "No location is available to evaluate opening hours.");
    }
    for (const [index, location] of targets.entries()) {
      const stopIndex = input.waypoints.findIndex((waypoint) => waypoint.id === location.id);
      const arrivalTime = stopIndex >= 0
        ? arrivalAtStop(departure, input.route, stopIndex, input.stopDurations, context.waitingDurationSeconds)
        : arrival;
      const hours = evaluateOpeningHours(
        location.openingHours,
        arrivalTime,
        stopIndex >= 0 ? input.stopDurations[stopIndex]?.durationSeconds ?? 0 : 0,
        location.timezone ?? timezone,
      );
      if (hours.status === "unknown") {
        return evaluation(constraint, "unknown", constraint.wording, location.openingHours ?? null, [hours.reason], hours.reason);
      }
      if (hours.status === "closed") {
        return evaluation(
          constraint,
          "violated",
          constraint.wording,
          formatZonedClock(arrivalTime, timezone),
          [location.openingHours ?? "unavailable"],
          `${location.name ?? location.label} is closed at the estimated arrival time.`,
        );
      }
      void index;
    }
    return evaluation(
      constraint,
      "satisfied",
      constraint.wording,
      formatZonedTimestamp(arrival, timezone),
      targets.map((location) => location.openingHours ?? "unavailable"),
      "Estimated arrival and stop duration fall within verified opening hours.",
    );
  }

  if (constraint.strength === "soft") {
    const ranked = (input.alternativesEvaluated ?? 1) > 1;
    return evaluation(
      constraint,
      ranked ? "satisfied" : "not_applicable",
      constraint.wording,
      null,
      [ranked ? "soft preference used for ranking" : "no alternative routes were compared"],
      ranked
        ? `Preference used when ranking alternatives: ${constraint.wording}.`
        : `Preference recorded: ${constraint.wording}. No alternative routes were compared.`,
    );
  }

  return evaluation(constraint, "unknown", constraint.wording, null, [], "This constraint could not be evaluated with the available evidence.");
}

export function contradictoryConstraintIssues(intent: StructuredTripIntent): ConstraintConflict[] {
  const conflicts: ConstraintConflict[] = [];
  const departure = intent.constraints.find((constraint) => constraint.type === "departure_time" && constraint.timestamp);
  const deadline = intent.constraints.find((constraint) => constraint.type === "arrival_deadline" && constraint.timestamp);
  if (departure?.timestamp && deadline?.timestamp && Date.parse(departure.timestamp) >= Date.parse(deadline.timestamp)) {
    conflicts.push({
      constraintId: deadline.id,
      constraintType: "arrival_deadline",
      explanation: "The departure time is not earlier than the arrival deadline.",
      alternatives: ["Choose an earlier departure.", "Choose a later deadline."],
    });
  }
  const duration = intent.constraints.find((constraint) => constraint.type === "maximum_duration");
  const stopTotal = intent.waypoints.reduce((sum, waypoint) => sum + (waypoint.stopDurationMinutes ?? 0) * 60, 0);
  if (duration?.durationSeconds !== null && duration?.durationSeconds !== undefined && stopTotal > duration.durationSeconds) {
    conflicts.push({
      constraintId: duration.id,
      constraintType: "maximum_duration",
      explanation: "Required stop durations already exceed the maximum trip duration.",
      alternatives: ["Shorten a stop only if you choose to.", "Increase the maximum trip duration."],
    });
  }
  return conflicts;
}
