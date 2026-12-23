import {
  createEmptyTripIntent,
  type IntentExtraction,
  type StructuredTripIntent,
  type TripIssue,
  type TripPreference,
} from "./ai.schemas.js";
import type { ResolvedLocation } from "./location-resolution.js";
import { applyConstraintChanges, normalizeTripConstraints } from "./constraint-normalize.js";
import { getClock } from "./clock.js";

export interface TripIntentUpdate {
  tripIntent: StructuredTripIntent;
  clarificationQuestion: string | null;
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function textsMatch(left: string, right: string): boolean {
  const first = normalized(left);
  const second = normalized(right);
  return Boolean(first) && Boolean(second) && (
    first === second || first.includes(second) || second.includes(first)
  );
}

function waypointAliases(
  intent: StructuredTripIntent,
  index: number,
  locations: ResolvedLocation[],
): string[] {
  const aliases = [intent.waypoints[index]?.location.text ?? ""];
  const resolved = locations.find((location) => location.field === `waypoint:${index}`);
  if (!resolved) return aliases.filter(Boolean);
  aliases.push(resolved.query);
  if (resolved.selected?.name) aliases.push(resolved.selected.name);
  if (resolved.selected?.label) aliases.push(resolved.selected.label);
  if (resolved.selected?.addressLine1) aliases.push(resolved.selected.addressLine1);
  return aliases.filter(Boolean);
}

function findWaypointIndex(
  intent: StructuredTripIntent,
  matchText: string | null,
  position: number | null,
  locations: ResolvedLocation[] = [],
  allowSingleStopFallback = false,
): number {
  if (position !== null && position >= 1 && position <= intent.waypoints.length) return position - 1;
  if (matchText !== null) {
    const matched = intent.waypoints.findIndex((_, index) =>
      waypointAliases(intent, index, locations).some((alias) => textsMatch(alias, matchText)),
    );
    if (matched >= 0) return matched;
  }
  if (allowSingleStopFallback && intent.waypoints.length === 1) return 0;
  return -1;
}

function samePreference(first: TripPreference, second: TripPreference): boolean {
  return normalized(first.value) === normalized(second.value) &&
    normalized(first.target ?? "") === normalized(second.target ?? "");
}

function applyListPreference(
  current: TripPreference[],
  change: IntentExtraction["preferenceChanges"][number],
): TripPreference[] {
  if (change.operation === "clear") return [];
  if (change.value === null) return current;
  if (change.operation !== "remove" && change.strength === null) return current;
  const candidate: TripPreference = {
    value: change.value,
    strength: change.strength ?? "soft",
    target: change.target,
  };
  if (change.operation === "remove") {
    return current.filter((preference) => !samePreference(preference, candidate));
  }
  if (change.operation === "set") return [candidate];
  return current.some((preference) => samePreference(preference, candidate))
    ? current
    : [...current, candidate];
}

function missingIssue(field: "origin" | "destination"): TripIssue {
  return {
    kind: "missing",
    field,
    detail: field === "origin"
      ? "A starting location is required before route planning."
      : "A destination is required before route planning.",
  };
}

function mergeRequiredIssues(
  intent: StructuredTripIntent,
  extractedIssues: TripIssue[],
): TripIssue[] {
  const issues = [...extractedIssues];
  for (const field of ["origin", "destination"] as const) {
    if (intent[field] === null && !issues.some((issue) => issue.field === field)) {
      issues.push(missingIssue(field));
    }
  }
  return issues;
}

function fallbackClarification(issues: TripIssue[]): string | null {
  const missingOrigin = issues.some((issue) => issue.kind === "missing" && issue.field === "origin");
  const missingDestination = issues.some(
    (issue) => issue.kind === "missing" && issue.field === "destination",
  );
  if (missingOrigin && missingDestination) {
    return "Where would you like to start, and where would you like to go?";
  }
  if (missingOrigin) return "Where would you like to start?";
  if (missingDestination) return "Where would you like to go?";
  if (issues.length > 0) return `Could you clarify ${issues[0]!.detail.toLocaleLowerCase()}`;
  return null;
}

export function applyIntentExtraction(
  current: StructuredTripIntent,
  extraction: IntentExtraction,
  locations: ResolvedLocation[] = [],
): TripIntentUpdate {
  if (
    extraction.intent === "general_conversation" ||
    extraction.intent === "unsupported_request"
  ) {
    return { tripIntent: structuredClone(current), clarificationQuestion: null };
  }

  const updated = extraction.startsNewTrip
    ? createEmptyTripIntent()
    : structuredClone(current);

  for (const [field, change] of [
    ["origin", extraction.originChange],
    ["destination", extraction.destinationChange],
  ] as const) {
    if (change.operation === "set" && change.location !== null) {
      updated[field] = change.location;
    } else if (change.operation === "clear") {
      updated[field] = null;
    }
  }

  for (const change of extraction.waypointChanges) {
    if (change.operation === "clear_all") {
      updated.waypoints = [];
      continue;
    }
    const index = findWaypointIndex(
      updated,
      change.matchText,
      change.position,
      locations,
      change.operation === "remove" || change.operation === "replace",
    );
    if (change.operation === "remove") {
      if (index >= 0) updated.waypoints.splice(index, 1);
      continue;
    }
    if (change.waypoint === null) continue;
    if (change.operation === "replace") {
      if (index >= 0) updated.waypoints.splice(index, 1, change.waypoint);
      continue;
    }
    const existingIndex = findWaypointIndex(
      updated,
      change.waypoint.location.text,
      null,
      locations,
    );
    if (existingIndex >= 0) {
      if (change.waypoint.stopDurationMinutes !== null) {
        updated.waypoints[existingIndex]!.stopDurationMinutes = change.waypoint.stopDurationMinutes;
      }
      continue;
    }
    const insertionIndex = change.position === null
      ? updated.waypoints.length
      : Math.min(change.position - 1, updated.waypoints.length);
    updated.waypoints.splice(insertionIndex, 0, change.waypoint);
  }

  for (const change of extraction.stopDurationChanges) {
    const index = findWaypointIndex(updated, change.waypointText, null, locations);
    if (index >= 0) {
      updated.waypoints[index]!.stopDurationMinutes =
        change.operation === "remove" ? null : change.durationMinutes;
    }
  }

  const destinationResolution = extraction.locationResolutions.find((item) => item.field === "destination");
  if (extraction.destinationChange.operation === "clear") {
    updated.destinationSelection = null;
  } else if (destinationResolution) {
    updated.destinationSelection = {
      kind: destinationResolution.kind,
      criteria: destinationResolution.criteria,
    };
  } else if (extraction.destinationChange.operation === "set") {
    updated.destinationSelection = null;
  }

  updated.waypointSelections = updated.waypoints.map((_, index) => {
    const extracted = extraction.locationResolutions.find(
      (item) => item.field === "waypoint" && item.waypointIndex === index,
    );
    if (extracted) return { kind: extracted.kind, criteria: extracted.criteria };
    return updated.waypointSelections[index] ?? (
      extraction.placeSearch?.role === "waypoint" &&
      updated.waypoints[index]?.location.text === extraction.placeSearch.query
        ? { kind: "selection_criteria" as const, criteria: "along_route" as const }
        : null
    );
  });

  for (const change of extraction.preferenceChanges) {
    const preference = change.value === null || change.strength === null
      ? null
      : { value: change.value, strength: change.strength, target: change.target };
    if (change.category === "arrival_deadline") {
      if (change.operation === "clear" || change.operation === "remove") {
        updated.arrivalDeadline = null;
      } else if (preference) {
        updated.arrivalDeadline = keepHard(updated.arrivalDeadline, preference);
      }
    } else if (change.category === "budget") {
      if (change.operation === "clear" || change.operation === "remove") {
        updated.budget = null;
      } else if (preference) {
        updated.budget = keepHard(updated.budget, preference);
      }
    } else if (change.category === "maximum_detour") {
      if (change.operation === "clear" || change.operation === "remove") {
        updated.maximumDetour = null;
      } else if (preference) {
        if (updated.maximumDetour?.strength === "hard" && preference.strength === "soft") {
          updated.maximumDetour = { ...preference, strength: "hard" };
        } else {
          updated.maximumDetour = preference;
        }
      }
    } else if (change.category === "departure_time") {
      if (change.operation === "clear" || change.operation === "remove") {
        updated.departureTime = null;
      } else if (preference) {
        updated.departureTime = keepHard(updated.departureTime, preference);
      }
    } else if (change.category === "maximum_duration") {
      if (change.operation === "clear" || change.operation === "remove") {
        updated.maximumDuration = null;
      } else if (preference) {
        updated.maximumDuration = keepHard(updated.maximumDuration, preference);
      }
    } else if (change.category === "fuel") {
      updated.fuelRequirements = applyListPreference(updated.fuelRequirements, change);
    } else if (change.category === "opening_hours") {
      updated.openingHoursRequirements = applyListPreference(updated.openingHoursRequirements, change);
    } else if (change.category === "accessibility") {
      updated.accessibilityRequirements = applyListPreference(
        updated.accessibilityRequirements,
        change,
      );
    } else if (change.category === "route_preference") {
      updated.routePreferences = applyListPreference(updated.routePreferences, change);
    } else {
      updated.otherPreferences = applyListPreference(updated.otherPreferences, change);
    }
  }

  if (extraction.allowReorderChange !== null) {
    updated.allowReorder = extraction.allowReorderChange;
  }
  updated.constraints = applyConstraintChanges(updated.constraints, extraction.constraintChanges);
  if (updated.waypoints.length <= 1) {
    updated.constraints = updated.constraints.filter((constraint) => constraint.type !== "required_stop_order");
  }
  const timezone = "UTC";
  const normalized = normalizeTripConstraints(updated, getClock().now(), timezone);

  normalized.missingOrAmbiguous = mergeRequiredIssues(
    normalized,
    extraction.missingOrAmbiguous,
  );
  return {
    tripIntent: normalized,
    clarificationQuestion:
      extraction.clarificationQuestion ?? fallbackClarification(normalized.missingOrAmbiguous),
  };
}

function keepHard(current: TripPreference | null, next: TripPreference): TripPreference {
  if (current?.strength === "hard" && next.strength === "soft") {
    return { ...next, strength: "hard" };
  }
  return next;
}
