import type {
  IntentExtraction,
  LocationResolution,
  SelectionCriteria,
  StoredLocationSelection,
  StructuredTripIntent,
} from "./ai.schemas.js";
import type { LocationField } from "./location-resolution.js";

export interface SelectionDecision {
  authorized: boolean;
  criteria: SelectionCriteria | null;
  ask: boolean;
}

function fieldKey(field: LocationField): { field: "origin" | "destination" | "waypoint"; waypointIndex: number | null } {
  if (field === "origin" || field === "destination") {
    return { field, waypointIndex: null };
  }
  return { field: "waypoint", waypointIndex: Number(field.split(":")[1] ?? "0") };
}

function storedSelection(
  intent: StructuredTripIntent,
  field: LocationField,
): StoredLocationSelection | null {
  if (field === "destination") return intent.destinationSelection;
  if (field.startsWith("waypoint:")) {
    const index = Number(field.split(":")[1] ?? "0");
    return intent.waypointSelections[index] ?? null;
  }
  return null;
}

export function resolutionFor(
  extraction: IntentExtraction,
  intent: StructuredTripIntent,
  field: LocationField,
): LocationResolution | StoredLocationSelection | null {
  const key = fieldKey(field);
  const extracted = extraction.locationResolutions.find((item) =>
    item.field === key.field && (key.field !== "waypoint" || item.waypointIndex === key.waypointIndex),
  );
  return extracted ?? storedSelection(intent, field);
}

function candidateAuthorizes(extraction: IntentExtraction, field: LocationField): boolean {
  const selection = extraction.candidateSelection;
  if (!selection?.strategy) return false;
  if (selection.strategy !== "delegate" && selection.strategy !== "closest") return false;
  if (!selection.field) return true;
  const key = fieldKey(field);
  return selection.field === key.field;
}

export function selectionDecision(
  extraction: IntentExtraction,
  intent: StructuredTripIntent,
  field: LocationField,
): SelectionDecision {
  const resolution = resolutionFor(extraction, intent, field);
  const criteria = resolution && "criteria" in resolution ? resolution.criteria : null;

  if (candidateAuthorizes(extraction, field) || resolution?.kind === "delegated") {
    return {
      authorized: true,
      criteria: extraction.candidateSelection?.strategy === "closest" ? "nearest" : criteria,
      ask: false,
    };
  }
  if (resolution?.kind === "selection_criteria") {
    if (criteria === "cheapest" || criteria === "highest_rated") {
      return { authorized: false, criteria, ask: true };
    }
    return { authorized: true, criteria: criteria ?? "nearest", ask: false };
  }
  if (resolution?.kind === "clarification_response" && extraction.candidateSelection) {
    return {
      authorized: extraction.candidateSelection.strategy !== "choose" || Boolean(extraction.candidateSelection.selectionText || extraction.candidateSelection.candidateNumber),
      criteria,
      ask: false,
    };
  }
  if (resolution?.kind === "unspecified_preference" || resolution?.kind === "ambiguous") {
    return { authorized: false, criteria, ask: true };
  }
  if (extraction.clarificationNeeded && (field === "destination" || field.startsWith("waypoint:"))) {
    return { authorized: false, criteria, ask: true };
  }
  if (resolution?.kind === "explicit") {
    return { authorized: true, criteria, ask: false };
  }

  const search = extraction.placeSearch;
  if (search?.role === "waypoint" && search.mode === "along_route" && field.startsWith("waypoint:")) {
    return { authorized: true, criteria: "along_route", ask: false };
  }
  if (search?.role === "destination" && field === "destination") {
    return { authorized: false, criteria, ask: true };
  }
  return { authorized: true, criteria, ask: false };
}

export function planRequiresClarification(
  extraction: IntentExtraction,
  intent: StructuredTripIntent,
): boolean {
  if (extraction.clarificationNeeded) return true;
  if (!selectionDecision(extraction, intent, "destination").authorized && intent.destination) {
    return selectionDecision(extraction, intent, "destination").ask;
  }
  return intent.waypoints.some((_, index) => {
    const decision = selectionDecision(extraction, intent, `waypoint:${index}`);
    return decision.ask && !decision.authorized;
  });
}
