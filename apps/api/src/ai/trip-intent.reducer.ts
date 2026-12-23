import {
  createEmptyTripIntent,
  type IntentExtraction,
  type StructuredTripIntent,
  type TripIssue,
  type TripPreference,
} from "./ai.schemas.js";

export interface TripIntentUpdate {
  tripIntent: StructuredTripIntent;
  clarificationQuestion: string | null;
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function findWaypointIndex(
  intent: StructuredTripIntent,
  matchText: string | null,
  position: number | null,
): number {
  if (position !== null && position <= intent.waypoints.length) return position - 1;
  if (matchText === null) return -1;
  const match = normalized(matchText);
  return intent.waypoints.findIndex(({ location }) => {
    const candidate = normalized(location.text);
    return candidate === match || candidate.includes(match) || match.includes(candidate);
  });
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
    const index = findWaypointIndex(updated, change.matchText, change.position);
    if (change.operation === "remove") {
      if (index >= 0) updated.waypoints.splice(index, 1);
      continue;
    }
    if (change.waypoint === null) continue;
    if (change.operation === "replace") {
      if (index >= 0) updated.waypoints.splice(index, 1, change.waypoint);
      continue;
    }
    const insertionIndex = change.position === null
      ? updated.waypoints.length
      : Math.min(change.position - 1, updated.waypoints.length);
    updated.waypoints.splice(insertionIndex, 0, change.waypoint);
  }

  for (const change of extraction.stopDurationChanges) {
    const index = findWaypointIndex(updated, change.waypointText, null);
    if (index >= 0) {
      updated.waypoints[index]!.stopDurationMinutes =
        change.operation === "remove" ? null : change.durationMinutes;
    }
  }

  for (const change of extraction.preferenceChanges) {
    const preference = change.value === null || change.strength === null
      ? null
      : { value: change.value, strength: change.strength, target: change.target };
    if (change.category === "arrival_deadline") {
      if (change.operation === "clear" || change.operation === "remove") {
        updated.arrivalDeadline = null;
      } else if (preference) {
        updated.arrivalDeadline = preference;
      }
    } else if (change.category === "budget") {
      if (change.operation === "clear" || change.operation === "remove") {
        updated.budget = null;
      } else if (preference) {
        updated.budget = preference;
      }
    } else if (change.category === "maximum_detour") {
      if (change.operation === "clear" || change.operation === "remove") {
        updated.maximumDetour = null;
      } else if (preference) {
        updated.maximumDetour = preference;
      }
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

  updated.missingOrAmbiguous = mergeRequiredIssues(
    updated,
    extraction.missingOrAmbiguous,
  );
  return {
    tripIntent: updated,
    clarificationQuestion:
      extraction.clarificationQuestion ?? fallbackClarification(updated.missingOrAmbiguous),
  };
}
