import type { IntentExtraction, StructuredTripIntent } from "../src/ai/ai.schemas.js";
import type { ExecutionPlan, ExecutionPlanStep } from "../src/ai/execution-plan.js";
import type { ExecutionPlanResult, IntentExtractionResult } from "../src/ai/ai.service.js";

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

export function extractedIntent(
  overrides: Partial<IntentExtraction> = {},
): IntentExtraction {
  return {
    intent: "plan_trip",
    startsNewTrip: false,
    originChange: { operation: "preserve", location: null },
    destinationChange: { operation: "preserve", location: null },
    waypointChanges: [],
    stopDurationChanges: [],
    preferenceChanges: [],
    constraintChanges: [],
    allowReorderChange: null,
    missingOrAmbiguous: [],
    clarificationQuestion: null,
    assistantMessage: "I've updated the trip details.",
    originUsesCurrentLocation: false,
    answersPendingClarification: false,
    candidateSelection: null,
    placeSearch: null,
    locationResolutions: [],
    clarificationNeeded: false,
    ...overrides,
  };
}

export function modelResult(
  extraction: IntentExtraction,
): IntentExtractionResult {
  return {
    extraction,
    usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
  };
}

function emptyArgs(): ExecutionPlanStep["arguments"] {
  return {
    query: null,
    field: null,
    waypointIndex: null,
    limit: null,
    proximityFrom: null,
    searchMode: null,
    includeWaypoints: null,
    placeName: null,
    category: null,
    requestedMinutes: null,
  };
}

export function conventionalPlan(
  intent: StructuredTripIntent,
  extraction: IntentExtraction,
): ExecutionPlan {
  const steps: ExecutionPlanStep[] = [];
  const namedOrigin = intent.origin && !extraction.originUsesCurrentLocation;
  if (namedOrigin && intent.origin) {
    steps.push({
      id: "geocode-origin",
      tool: "geocode_place",
      purpose: "Resolve the named origin",
      dependsOn: [],
      arguments: { ...emptyArgs(), query: intent.origin.text, field: "origin", limit: 5, proximityFrom: "current_location" },
    });
  }
  const placeSearch = extraction.placeSearch;
  if (placeSearch?.role === "destination") {
    steps.push({
      id: "search-destination",
      tool: "search_nearby_places",
      purpose: "Find a nearby destination",
      dependsOn: namedOrigin ? ["geocode-origin"] : [],
      arguments: {
        ...emptyArgs(),
        query: placeSearch.query,
        limit: 5,
        proximityFrom: "origin",
        searchMode: "nearby",
      },
    });
  } else if (intent.destination) {
    steps.push({
      id: "geocode-destination",
      tool: "geocode_place",
      purpose: "Resolve the named destination",
      dependsOn: [],
      arguments: { ...emptyArgs(), query: intent.destination.text, field: "destination", limit: 5, proximityFrom: "origin" },
    });
  }
  intent.waypoints.forEach((waypoint, index) => {
    if (placeSearch?.role === "waypoint" && waypoint.location.text === placeSearch.query) return;
    steps.push({
      id: `geocode-waypoint-${index}`,
      tool: "geocode_place",
      purpose: "Resolve a named stop",
      dependsOn: [],
      arguments: {
        ...emptyArgs(),
        query: waypoint.location.text,
        field: "waypoint",
        waypointIndex: index,
        limit: 5,
        proximityFrom: "origin",
      },
    });
  });
  if (placeSearch?.role === "waypoint") {
    steps.push({
      id: "route-base",
      tool: "compute_route",
      purpose: "Calculate the route used for along-route search",
      dependsOn: steps.filter((step) => step.tool === "geocode_place" && step.arguments.field !== "waypoint").map((step) => step.id),
      arguments: { ...emptyArgs(), includeWaypoints: false },
    });
    steps.push({
      id: "search-along-route",
      tool: "search_nearby_places",
      purpose: "Find a verified stop along the route",
      dependsOn: ["route-base"],
      arguments: {
        ...emptyArgs(),
        query: placeSearch.query,
        limit: 5,
        proximityFrom: "route_sample",
        searchMode: "along_route",
      },
    });
  }
  steps.push({
    id: "route-final",
    tool: "compute_route",
    purpose: "Calculate the final verified route",
    dependsOn: steps.map((step) => step.id),
    arguments: { ...emptyArgs(), includeWaypoints: intent.waypoints.length > 0 || placeSearch?.role === "waypoint" },
  });
  const alongRoute = placeSearch?.role === "waypoint";
  const nearbyDestination = placeSearch?.role === "destination";
  const nearbyAuthorized = nearbyDestination && extraction.locationResolutions.some((item) =>
    item.field === "destination" && (
      item.kind === "delegated" ||
      (item.kind === "selection_criteria" && item.criteria !== "cheapest" && item.criteria !== "highest_rated")
    ),
  );
  return {
    objective: alongRoute ? "search_along_route" : nearbyDestination ? "search_nearby" : "propose_route",
    rationale: "Resolve the current trip and calculate a verified route.",
    clarificationRequired: nearbyDestination && !nearbyAuthorized,
    selectionAuthority: alongRoute
      ? "proceed_along_route"
      : nearbyAuthorized
        ? extraction.locationResolutions.some((item) => item.kind === "delegated") ? "proceed_delegated" : "proceed_criteria"
        : nearbyDestination
          ? "ask_user"
          : "proceed_explicit",
    steps,
  };
}

export function planResult(plan: ExecutionPlan): ExecutionPlanResult {
  return {
    plan,
    usage: { inputTokens: 80, outputTokens: 40, totalTokens: 120 },
  };
}
