import { describe, expect, it } from "vitest";
import { createEmptyTripIntent } from "../src/ai/ai.schemas.js";
import { applyIntentExtraction } from "../src/ai/trip-intent.reducer.js";
import { extractedIntent } from "./ai.fixtures.js";

const hardLocation = (text: string) => ({ text, strength: "hard" as const });

describe("structured trip intent reducer", () => {
  it("captures a simple destination and asks for the missing origin", () => {
    const update = applyIntentExtraction(
      createEmptyTripIntent(),
      extractedIntent({
        destinationChange: {
          operation: "set",
          location: hardLocation("Halifax Waterfront"),
        },
      }),
    );

    expect(update.tripIntent.destination).toEqual(hardLocation("Halifax Waterfront"));
    expect(update.tripIntent.origin).toBeNull();
    expect(update.tripIntent.missingOrAmbiguous).toContainEqual(
      expect.objectContaining({ kind: "missing", field: "origin" }),
    );
    expect(update.clarificationQuestion).toBe("Where would you like to start?");
  });

  it("adds ordered stops and updates stop duration, deadline, and preferences", () => {
    const initial = applyIntentExtraction(
      createEmptyTripIntent(),
      extractedIntent({
        originChange: { operation: "set", location: hardLocation("St. John's") },
        destinationChange: { operation: "set", location: hardLocation("Signal Hill") },
        waypointChanges: [
          {
            operation: "add",
            matchText: null,
            position: null,
            waypoint: { location: hardLocation("The Rooms"), stopDurationMinutes: null },
          },
          {
            operation: "add",
            matchText: null,
            position: null,
            waypoint: { location: hardLocation("Quidi Vidi"), stopDurationMinutes: 30 },
          },
        ],
        preferenceChanges: [
          {
            category: "arrival_deadline",
            operation: "set",
            value: "by 5 PM tomorrow",
            strength: "hard",
            target: null,
          },
          {
            category: "budget",
            operation: "set",
            value: "under $25",
            strength: "hard",
            target: null,
          },
          {
            category: "accessibility",
            operation: "add",
            value: "wheelchair accessible stops",
            strength: "hard",
            target: null,
          },
          {
            category: "route_preference",
            operation: "add",
            value: "avoid highways if possible",
            strength: "soft",
            target: null,
          },
        ],
      }),
    );

    expect(initial.tripIntent.waypoints.map(({ location }) => location.text)).toEqual([
      "The Rooms",
      "Quidi Vidi",
    ]);
    expect(initial.tripIntent.arrivalDeadline).toEqual(
      expect.objectContaining({ value: "by 5 PM tomorrow", strength: "hard" }),
    );
    expect(initial.tripIntent.budget?.value).toBe("under $25");
    expect(initial.tripIntent.accessibilityRequirements[0]?.strength).toBe("hard");
    expect(initial.tripIntent.routePreferences[0]?.strength).toBe("soft");
    expect(initial.tripIntent.missingOrAmbiguous).toEqual([]);
  });

  it("replaces and removes stops while preserving established constraints", () => {
    const current = createEmptyTripIntent();
    current.origin = hardLocation("Home");
    current.destination = hardLocation("Airport");
    current.arrivalDeadline = { value: "before 8 AM", strength: "hard", target: null };
    current.waypoints = [
      { location: hardLocation("Coffee shop"), stopDurationMinutes: 10 },
      { location: hardLocation("Pharmacy"), stopDurationMinutes: null },
      { location: hardLocation("Bakery"), stopDurationMinutes: null },
    ];

    const update = applyIntentExtraction(
      current,
      extractedIntent({
        intent: "modify_trip",
        waypointChanges: [
          {
            operation: "replace",
            matchText: "Coffee shop",
            position: null,
            waypoint: { location: hardLocation("Gas station"), stopDurationMinutes: 5 },
          },
          {
            operation: "remove",
            matchText: "Pharmacy",
            position: null,
            waypoint: null,
          },
        ],
        stopDurationChanges: [
          {
            operation: "set",
            waypointText: "Bakery",
            durationMinutes: 20,
          },
        ],
      }),
    );

    expect(update.tripIntent.waypoints).toEqual([
      { location: hardLocation("Gas station"), stopDurationMinutes: 5 },
      { location: hardLocation("Bakery"), stopDurationMinutes: 20 },
    ]);
    expect(update.tripIntent.destination).toEqual(current.destination);
    expect(update.tripIntent.arrivalDeadline).toEqual(current.arrivalDeadline);
  });

  it("changes a destination and records a maximum detour without changing the origin", () => {
    const current = createEmptyTripIntent();
    current.origin = hardLocation("Home");
    current.destination = hardLocation("Office");

    const update = applyIntentExtraction(
      current,
      extractedIntent({
        intent: "modify_trip",
        destinationChange: {
          operation: "set",
          location: hardLocation("Ferry terminal"),
        },
        preferenceChanges: [
          {
            category: "maximum_detour",
            operation: "set",
            value: "no more than 10 minutes",
            strength: "hard",
            target: null,
          },
        ],
      }),
    );

    expect(update.tripIntent.origin).toEqual(hardLocation("Home"));
    expect(update.tripIntent.destination).toEqual(hardLocation("Ferry terminal"));
    expect(update.tripIntent.maximumDetour).toEqual(
      expect.objectContaining({ value: "no more than 10 minutes", strength: "hard" }),
    );
  });

  it("preserves state for unrelated messages and replaces it for an explicit new trip", () => {
    const current = createEmptyTripIntent();
    current.origin = hardLocation("Home");
    current.destination = hardLocation("Work");

    const unrelated = applyIntentExtraction(
      current,
      extractedIntent({
        intent: "general_conversation",
        destinationChange: { operation: "clear", location: null },
        assistantMessage: "Hello!",
      }),
    );
    expect(unrelated.tripIntent).toEqual(current);

    const newTrip = applyIntentExtraction(
      unrelated.tripIntent,
      extractedIntent({
        startsNewTrip: true,
        destinationChange: {
          operation: "set",
          location: hardLocation("Cape Spear"),
        },
      }),
    );
    expect(newTrip.tripIntent.origin).toBeNull();
    expect(newTrip.tripIntent.destination).toEqual(hardLocation("Cape Spear"));
  });

  it("retains model-identified ambiguity and uses its clarification question", () => {
    const update = applyIntentExtraction(
      createEmptyTripIntent(),
      extractedIntent({
        missingOrAmbiguous: [
          {
            kind: "ambiguous",
            field: "destination",
            detail: "There are multiple places called Downtown.",
          },
        ],
        clarificationQuestion: "Which Downtown do you mean?",
      }),
    );

    expect(update.tripIntent.missingOrAmbiguous).toContainEqual(
      expect.objectContaining({ kind: "ambiguous", field: "destination" }),
    );
    expect(update.clarificationQuestion).toBe("Which Downtown do you mean?");
  });

  it("replaces a resolved category stop when the user names the verified place", () => {
    const current = createEmptyTripIntent();
    current.origin = hardLocation("Harbourfront");
    current.destination = hardLocation("Airport");
    current.waypoints = [{ location: hardLocation("coffee shop"), stopDurationMinutes: null }];

    const update = applyIntentExtraction(
      current,
      extractedIntent({
        intent: "modify_trip",
        waypointChanges: [
          {
            operation: "replace",
            matchText: "Corner Cafe",
            position: null,
            waypoint: { location: hardLocation("gas station"), stopDurationMinutes: null },
          },
        ],
      }),
      [{
        field: "waypoint:0",
        query: "coffee shop",
        status: "resolved",
        candidates: [{
          candidateId: "cafe-1",
          rank: 1,
          location: { id: "cafe-1", name: "Corner Cafe", label: "Corner Cafe, Toronto", latitude: 43.65, longitude: -79.4, resultType: "amenity" },
          score: 100,
          distanceMeters: 200,
        }],
        selectedCandidateId: "cafe-1",
        selected: { id: "cafe-1", name: "Corner Cafe", label: "Corner Cafe, Toronto", latitude: 43.65, longitude: -79.4, resultType: "amenity" },
      }],
    );

    expect(update.tripIntent.waypoints.map(({ location }) => location.text)).toEqual(["gas station"]);
    expect(update.tripIntent.origin).toEqual(hardLocation("Harbourfront"));
    expect(update.tripIntent.destination).toEqual(hardLocation("Airport"));
  });
});
