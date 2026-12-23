import type { IntentExtraction } from "../src/ai/ai.schemas.js";
import type { IntentExtractionResult } from "../src/ai/ai.service.js";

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
    missingOrAmbiguous: [],
    clarificationQuestion: null,
    assistantMessage: "I've updated the trip details.",
    originUsesCurrentLocation: false,
    answersPendingClarification: false,
    candidateSelection: null,
    placeSearch: null,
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
