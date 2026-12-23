import { describe, expect, it } from "vitest";
import { createEmptyTripIntent } from "../src/ai/ai.schemas.js";
import { planRequiresClarification, selectionDecision } from "../src/ai/clarification-policy.js";
import { extractedIntent } from "./ai.fixtures.js";

const hard = (text: string) => ({ text, strength: "hard" as const });

describe("clarification policy", () => {
  it("asks when a destination preference is unspecified and proceeds when nearest is requested", () => {
    const intent = createEmptyTripIntent();
    intent.destination = hard("coffee");
    const unspecified = extractedIntent({
      destinationChange: { operation: "set", location: hard("coffee") },
      placeSearch: { query: "coffee", mode: "nearby", role: "destination" },
      locationResolutions: [{ field: "destination", kind: "unspecified_preference", criteria: null, waypointIndex: null }],
      clarificationNeeded: true,
    });
    expect(selectionDecision(unspecified, intent, "destination")).toEqual({
      authorized: false,
      criteria: null,
      ask: true,
    });
    expect(planRequiresClarification(unspecified, intent)).toBe(true);

    const nearest = extractedIntent({
      destinationChange: { operation: "set", location: hard("coffee shop") },
      placeSearch: { query: "coffee shop", mode: "nearby", role: "destination" },
      locationResolutions: [{ field: "destination", kind: "selection_criteria", criteria: "nearest", waypointIndex: null }],
      clarificationNeeded: false,
    });
    expect(selectionDecision(nearest, intent, "destination").authorized).toBe(true);
  });

  it("treats along-route category searches as authorized selection", () => {
    const intent = createEmptyTripIntent();
    intent.origin = hard("Union Station");
    intent.destination = hard("Airport");
    intent.waypoints = [{ location: hard("pharmacy"), stopDurationMinutes: null }];
    const extraction = extractedIntent({
      placeSearch: { query: "pharmacy", mode: "along_route", role: "waypoint" },
      locationResolutions: [{ field: "waypoint", kind: "selection_criteria", criteria: "along_route", waypointIndex: 0 }],
    });
    expect(selectionDecision(extraction, intent, "waypoint:0").authorized).toBe(true);
  });
});
