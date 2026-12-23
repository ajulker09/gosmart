import type {
  ConstraintChange,
  StructuredConstraint,
  StructuredTripIntent,
  TripPreference,
} from "./ai.schemas.js";
import {
  constraintFromPreference,
  detourTypeFromWording,
  parseDistanceMeters,
  parseDurationSeconds,
  parseMoney,
  parseRangeMeters,
  parseTimestamp,
  routePreferenceType,
} from "./constraint-parser.js";

function constraintId(type: StructuredConstraint["type"], target: string | null, index = 0): string {
  return `${type}:${target ?? "trip"}:${index}`;
}

function fromChange(change: ConstraintChange, index: number): StructuredConstraint | null {
  if (!change.wording && change.operation !== "clear" && change.operation !== "remove") return null;
  return {
    id: constraintId(change.type, change.target, index),
    type: change.type,
    strength: change.strength ?? "hard",
    wording: change.wording ?? change.type,
    target: change.target,
    timestamp: change.timestamp,
    durationSeconds: change.durationSeconds,
    distanceMeters: change.distanceMeters,
    amount: change.amount,
    currency: change.currency,
    rangeMeters: change.rangeMeters,
  };
}

const SINGLETON_CONSTRAINT_TYPES = new Set<StructuredConstraint["type"]>([
  "arrival_deadline",
  "departure_time",
  "maximum_duration",
  "maximum_detour_distance",
  "maximum_detour_duration",
  "maximum_total_detour_duration",
  "maximum_budget",
  "required_stop_order",
  "minimize_driving_time",
  "minimize_distance",
  "minimize_detours",
]);

function sameConstraint(left: StructuredConstraint, right: StructuredConstraint): boolean {
  if (left.type !== right.type) return false;
  if (SINGLETON_CONSTRAINT_TYPES.has(left.type)) return true;
  return (left.target ?? "") === (right.target ?? "");
}

function textsMatch(left: string, right: string): boolean {
  const first = left.trim().toLocaleLowerCase();
  const second = right.trim().toLocaleLowerCase();
  return Boolean(first) && Boolean(second) && (
    first === second || first.includes(second) || second.includes(first)
  );
}

function keepRelevantConstraints(
  intent: StructuredTripIntent,
  constraints: StructuredConstraint[],
): StructuredConstraint[] {
  return constraints.filter((constraint) => {
    if (
      constraint.type === "required_stop" ||
      constraint.type === "required_stop_duration" ||
      constraint.type === "prefer_stop_duration"
    ) {
      const target = constraint.target ?? constraint.wording;
      return intent.waypoints.some((waypoint) => textsMatch(waypoint.location.text, target));
    }
    if (constraint.type === "required_stop_order") {
      return intent.waypoints.length > 1 && !intent.allowReorder;
    }
    return true;
  });
}

export function applyConstraintChanges(
  current: StructuredConstraint[],
  changes: ConstraintChange[],
): StructuredConstraint[] {
  let next = [...current];
  changes.forEach((change, index) => {
    if (change.operation === "clear") {
      next = next.filter((constraint) => constraint.type !== change.type);
      return;
    }
    const incoming = fromChange(change, index);
    if (!incoming) return;
    if (change.operation === "remove") {
      next = next.filter((constraint) => !sameConstraint(constraint, incoming));
      return;
    }
    const existing = next.find((constraint) => sameConstraint(constraint, incoming));
    if (change.operation === "relax") {
      next = next.map((constraint) =>
        sameConstraint(constraint, incoming)
          ? { ...constraint, ...incoming, strength: "soft" }
          : constraint,
      );
      if (!existing) next.push({ ...incoming, strength: "soft" });
      return;
    }
    if (existing?.strength === "hard" && incoming.strength === "soft") {
      incoming.strength = "hard";
    }
    if (change.operation === "set") {
      next = [...next.filter((constraint) => !sameConstraint(constraint, incoming)), incoming];
      return;
    }
    if (!existing) next.push(incoming);
    else {
      next = next.map((constraint) => (sameConstraint(constraint, incoming) ? incoming : constraint));
    }
  });
  return next;
}

function preferenceConstraint(
  type: StructuredConstraint["type"],
  preference: TripPreference,
  now: Date,
  timeZone: string,
  index = 0,
): StructuredConstraint {
  return constraintFromPreference(constraintId(type, preference.target, index), type, preference, now, timeZone);
}

export function deriveConstraints(
  intent: StructuredTripIntent,
  now: Date,
  timeZone: string,
): StructuredConstraint[] {
  const derived: StructuredConstraint[] = [];
  if (intent.arrivalDeadline) {
    derived.push(preferenceConstraint("arrival_deadline", intent.arrivalDeadline, now, timeZone));
  }
  if (intent.departureTime) {
    derived.push(preferenceConstraint("departure_time", intent.departureTime, now, timeZone));
  }
  if (intent.maximumDuration) {
    derived.push(preferenceConstraint("maximum_duration", intent.maximumDuration, now, timeZone));
  }
  if (intent.maximumDetour) {
    derived.push(
      preferenceConstraint(
        detourTypeFromWording(intent.maximumDetour.value),
        intent.maximumDetour,
        now,
        timeZone,
      ),
    );
  }
  if (intent.budget) {
    derived.push(preferenceConstraint("maximum_budget", intent.budget, now, timeZone));
  }
  intent.accessibilityRequirements.forEach((preference, index) => {
    derived.push(
      preferenceConstraint(
        preference.strength === "soft" ? "prefer_accessibility" : "accessibility",
        preference,
        now,
        timeZone,
        index,
      ),
    );
  });
  intent.fuelRequirements.forEach((preference, index) => {
    const range = parseRangeMeters(preference.value);
    derived.push(
      preferenceConstraint(range !== null ? "fuel_range" : "fuel_required", preference, now, timeZone, index),
    );
  });
  intent.openingHoursRequirements.forEach((preference, index) => {
    derived.push(preferenceConstraint("opening_hours", preference, now, timeZone, index));
  });
  intent.routePreferences.forEach((preference, index) => {
    const type = routePreferenceType(preference.value) ?? "prefer_convenient_stop";
    derived.push(preferenceConstraint(type, preference, now, timeZone, index));
  });
  intent.waypoints.forEach((waypoint, index) => {
    derived.push({
      id: constraintId("required_stop", waypoint.location.text, index),
      type: "required_stop",
      strength: waypoint.location.strength,
      wording: waypoint.location.text,
      target: waypoint.location.text,
      timestamp: null,
      durationSeconds: null,
      distanceMeters: null,
      amount: null,
      currency: null,
      rangeMeters: null,
    });
    if (waypoint.stopDurationMinutes !== null) {
      derived.push({
        id: constraintId("required_stop_duration", waypoint.location.text, index),
        type: waypoint.location.strength === "soft" ? "prefer_stop_duration" : "required_stop_duration",
        strength: waypoint.location.strength,
        wording: `${waypoint.stopDurationMinutes} minutes`,
        target: waypoint.location.text,
        timestamp: null,
        durationSeconds: waypoint.stopDurationMinutes * 60,
        distanceMeters: null,
        amount: null,
        currency: null,
        rangeMeters: null,
      });
    }
  });
  if (intent.waypoints.length > 1 && !intent.allowReorder) {
    derived.push({
      id: "required_stop_order:trip:0",
      type: "required_stop_order",
      strength: "hard",
      wording: intent.waypoints.map((waypoint) => waypoint.location.text).join(" → "),
      target: null,
      timestamp: null,
      durationSeconds: null,
      distanceMeters: null,
      amount: null,
      currency: null,
      rangeMeters: null,
    });
  }
  return derived;
}

function fillParsedValues(
  constraint: StructuredConstraint,
  now: Date,
  timeZone: string,
): StructuredConstraint {
  const next = { ...constraint };
  if (next.type === "arrival_deadline" || next.type === "departure_time") {
    const parsedWording = parseTimestamp(next.wording, now, timeZone)?.iso ?? null;
    const parsedExisting = next.timestamp && Number.isFinite(Date.parse(next.timestamp)) && /Z$|[+-]\d{2}:\d{2}$/.test(next.timestamp)
      ? next.timestamp
      : parseTimestamp(next.timestamp ?? "", now, timeZone)?.iso ?? null;
    next.timestamp = parsedWording ?? parsedExisting;
  }
  if (
    (next.type === "maximum_duration" ||
      next.type === "maximum_detour_duration" ||
      next.type === "maximum_total_detour_duration" ||
      next.type === "required_stop_duration" ||
      next.type === "prefer_stop_duration") &&
    next.durationSeconds === null
  ) {
    next.durationSeconds = parseDurationSeconds(next.wording);
  }
  if ((next.type === "maximum_detour_distance" || next.type === "fuel_range") && next.distanceMeters === null) {
    next.distanceMeters = parseDistanceMeters(next.wording);
    next.rangeMeters = next.distanceMeters;
  }
  if ((next.type === "maximum_budget" || next.type === "prefer_lower_cost") && next.amount === null) {
    const money = parseMoney(next.wording);
    if (money) {
      next.amount = money.amount;
      next.currency = money.currency;
    }
  }
  return next;
}

export function mergeConstraints(
  explicit: StructuredConstraint[],
  derived: StructuredConstraint[],
  now: Date,
  timeZone: string,
): StructuredConstraint[] {
  const merged = [...explicit.map((constraint) => fillParsedValues(constraint, now, timeZone))];
  for (const constraint of derived.map((item) => fillParsedValues(item, now, timeZone))) {
    const existingIndex = merged.findIndex((item) => sameConstraint(item, constraint));
    if (existingIndex < 0) {
      merged.push(constraint);
      continue;
    }
    const existing = merged[existingIndex]!;
    merged[existingIndex] = {
      ...constraint,
      ...existing,
      strength: existing.strength === "hard" || constraint.strength === "hard" ? existing.strength : constraint.strength,
      wording: existing.wording || constraint.wording,
    };
    if (existing.strength === "hard" && constraint.strength === "soft") {
      merged[existingIndex]!.strength = existing.strength;
    }
  }
  return merged.slice(0, 40);
}

export function normalizeTripConstraints(
  intent: StructuredTripIntent,
  now: Date,
  timeZone: string,
): StructuredTripIntent {
  return {
    ...intent,
    constraints: keepRelevantConstraints(
      intent,
      mergeConstraints(intent.constraints, deriveConstraints(intent, now, timeZone), now, timeZone),
    ),
  };
}
