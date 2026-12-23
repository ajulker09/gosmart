import { afterEach, describe, expect, it } from "vitest";
import type { ComputedRoute, LocationResult } from "@gosmart/shared";
import { createEmptyTripIntent } from "../src/ai/ai.schemas.js";
import { resetClock, setClock } from "../src/ai/clock.js";
import { evaluateConstraints } from "../src/ai/constraint-engine.js";
import { normalizeTripConstraints } from "../src/ai/constraint-normalize.js";
import { evaluateOpeningHours } from "../src/ai/opening-hours.js";
import { rankAlternatives, waypointPermutations, type RouteAlternative } from "../src/ai/route-optimizer.js";
import { applyIntentExtraction } from "../src/ai/trip-intent.reducer.js";
import { extractedIntent } from "./ai.fixtures.js";
import { totalTripDurationSeconds, zonedTimeToUtc } from "../src/ai/time-math.js";

const clock = { now: () => new Date("2026-06-15T12:00:00.000Z") };

afterEach(() => {
  resetClock();
});

function place(id: string, name: string, extras: Partial<LocationResult> = {}): LocationResult {
  return { id, name, label: name, latitude: 43.6, longitude: -79.4, resultType: "amenity", timezone: "America/Toronto", ...extras };
}

function route(distanceMeters: number, durationSeconds: number, legs?: ComputedRoute["legs"]): ComputedRoute {
  return {
    geometry: { type: "MultiLineString", coordinates: [[[-79.4, 43.6], [-79.5, 43.7]]] },
    distanceMeters,
    durationSeconds,
    legs: legs ?? [{ distanceMeters, durationSeconds, instructions: [] }],
  };
}

function intentWith(overrides: (intent: ReturnType<typeof createEmptyTripIntent>) => void) {
  const intent = createEmptyTripIntent();
  intent.origin = { text: "Home", strength: "hard" };
  intent.destination = { text: "Airport", strength: "hard" };
  overrides(intent);
  return normalizeTripConstraints(intent, clock.now(), "America/Toronto");
}

describe("deterministic constraint engine", () => {
  it("calculates arrival from driving, stop, and waiting durations across midnight", () => {
    expect(totalTripDurationSeconds(1_800, 1_200, 300)).toBe(3_300);
    setClock({ now: () => new Date("2026-06-16T03:30:00.000Z") });
    const intent = intentWith((value) => {
      value.waypoints = [{ location: { text: "Cafe", strength: "hard" }, stopDurationMinutes: 20 }];
      value.arrivalDeadline = { value: "1:00 AM", strength: "hard", target: null };
    });
    const result = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("c", "Cafe")],
      route: route(24_000, 1_800, [{ distanceMeters: 12_000, durationSeconds: 900, instructions: [] }, { distanceMeters: 12_000, durationSeconds: 900, instructions: [] }]),
      baselineRoute: route(20_000, 1_500),
      stopDurations: [{ name: "Cafe", durationSeconds: 1_200, isEstimate: false }],
      timezone: "America/Toronto",
      clock: { now: () => new Date("2026-06-16T03:30:00.000Z") },
    });
    expect(result.tripDurationSeconds).toBe(3_000);
    expect(result.arrivalAt).toBe("2026-06-16T04:20:00.000Z");
    expect(result.evaluations.find((item) => item.constraintType === "arrival_deadline")?.status).toBe("satisfied");
  });

  it("marks an impossible deadline as violated using evaluated arrival", () => {
    const intent = intentWith((value) => {
      value.arrivalDeadline = { value: "8:20 AM", strength: "hard", target: null };
    });
    const result = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [],
      route: route(24_000, 1_800),
      baselineRoute: route(24_000, 1_800),
      stopDurations: [],
      timezone: "America/Toronto",
      clock,
    });
    expect(result.arrivalAt).toBe("2026-06-15T12:30:00.000Z");
    expect(result.feasibility).toBe("infeasible");
    expect(result.canConfirm).toBe(false);
    expect(result.conflicts[0]?.explanation).toContain("8:30 AM");
  });

  it("evaluates detours from verified baseline and candidate routes", () => {
    const intent = intentWith((value) => {
      value.maximumDetour = { value: "no more than 10 minutes", strength: "hard", target: null };
      value.waypoints = [{ location: { text: "Cafe", strength: "hard" }, stopDurationMinutes: 20 }];
    });
    const feasible = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("c", "Cafe")],
      route: route(27_000, 2_100),
      baselineRoute: route(24_000, 1_800),
      stopDurations: [{ name: "Cafe", durationSeconds: 1_200, isEstimate: false }],
      timezone: "America/Toronto",
      clock,
    });
    expect(feasible.detourDistanceMeters).toBe(3_000);
    expect(feasible.detourDurationSeconds).toBe(300);
    expect(feasible.evaluations.find((item) => item.constraintType === "maximum_detour_duration")?.status).toBe("satisfied");

    const infeasible = evaluateConstraints({
      intent: intentWith((value) => {
        value.maximumDetour = { value: "no more than 4 minutes", strength: "hard", target: null };
      }),
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("c", "Cafe")],
      route: route(27_000, 2_100),
      baselineRoute: route(24_000, 1_800),
      stopDurations: [{ name: "Cafe", durationSeconds: 1_200, isEstimate: false }],
      timezone: "America/Toronto",
      clock,
    });
    expect(infeasible.evaluations.find((item) => item.constraintType === "maximum_detour_duration")?.actualValue).toBe("300 s");
    expect(infeasible.feasibility).toBe("infeasible");
  });

  it("keeps budget, accessibility, fuel, and opening hours unknown without evidence", () => {
    const intent = intentWith((value) => {
      value.budget = { value: "under $40", strength: "hard", target: null };
      value.accessibilityRequirements = [{ value: "wheelchair accessible", strength: "hard", target: null }];
      value.openingHoursRequirements = [{ value: "must be open", strength: "hard", target: null }];
      value.fuelRequirements = [{ value: "80 km remaining", strength: "hard", target: null }];
      value.waypoints = [{ location: { text: "Cafe", strength: "hard" }, stopDurationMinutes: 15 }];
    });
    const result = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("c", "Cafe")],
      route: route(20_000, 1_200, [{ distanceMeters: 8_000, durationSeconds: 500, instructions: [] }, { distanceMeters: 12_000, durationSeconds: 700, instructions: [] }]),
      baselineRoute: route(18_000, 1_000),
      stopDurations: [{ name: "Cafe", durationSeconds: 900, isEstimate: false }],
      timezone: "America/Toronto",
      clock,
    });
    expect(result.evaluations.find((item) => item.constraintType === "maximum_budget")?.status).toBe("unknown");
    expect(result.evaluations.find((item) => item.constraintType === "accessibility")?.status).toBe("unknown");
    expect(result.evaluations.find((item) => item.constraintType === "opening_hours")?.status).toBe("unknown");
    expect(result.evaluations.find((item) => item.constraintType === "fuel_range")?.status).toBe("satisfied");
    expect(result.feasibility).toBe("unknown");
    expect(result.canConfirm).toBe(false);
  });

  it("uses verified accessibility and opening-hour evidence when present", () => {
    const intent = intentWith((value) => {
      value.accessibilityRequirements = [{ value: "wheelchair accessible", strength: "hard", target: "Cafe" }];
      value.openingHoursRequirements = [{ value: "must be open", strength: "hard", target: "Cafe" }];
      value.waypoints = [{ location: { text: "Cafe", strength: "hard" }, stopDurationMinutes: 20 }];
    });
    const open = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("c", "Cafe", { wheelchair: "yes", openingHours: "Mo-Su 07:00-18:00" })],
      route: route(10_000, 900, [{ distanceMeters: 4_000, durationSeconds: 300, instructions: [] }, { distanceMeters: 6_000, durationSeconds: 600, instructions: [] }]),
      baselineRoute: route(9_000, 800),
      stopDurations: [{ name: "Cafe", durationSeconds: 1_200, isEstimate: false }],
      timezone: "America/Toronto",
      clock,
    });
    expect(open.evaluations.find((item) => item.constraintType === "accessibility")?.status).toBe("satisfied");
    expect(open.evaluations.find((item) => item.constraintType === "opening_hours")?.status).toBe("satisfied");

    const categoryTarget = evaluateConstraints({
      intent: intentWith((value) => {
        value.accessibilityRequirements = [{ value: "wheelchair accessible", strength: "hard", target: "coffee shop" }];
        value.openingHoursRequirements = [{ value: "must be open", strength: "hard", target: "coffee shop" }];
        value.waypoints = [{ location: { text: "coffee shop", strength: "hard" }, stopDurationMinutes: 20 }];
      }),
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("c", "Corner Cafe", { openingHours: "Mo-Su 07:00-18:00" })],
      route: route(10_000, 900, [{ distanceMeters: 4_000, durationSeconds: 300, instructions: [] }, { distanceMeters: 6_000, durationSeconds: 600, instructions: [] }]),
      baselineRoute: route(9_000, 800),
      stopDurations: [{ name: "Corner Cafe", durationSeconds: 1_200, isEstimate: false }],
      timezone: "America/Toronto",
      clock,
    });
    expect(categoryTarget.evaluations.find((item) => item.constraintType === "accessibility")?.status).toBe("unknown");
    expect(categoryTarget.evaluations.find((item) => item.constraintType === "opening_hours")?.status).toBe("satisfied");

    const closed = evaluateOpeningHours("Mo-Su 07:00-08:10", new Date("2026-06-15T12:00:00.000Z"), 1_200, "America/Toronto");
    expect(closed.status).toBe("closed");
    expect(evaluateOpeningHours("24/7", new Date("2026-06-15T12:00:00.000Z"), 1_200, "America/Toronto")).toEqual({ status: "open", waitSeconds: 0 });
    expect(evaluateOpeningHours("Mo-Su 22:00-02:00", new Date("2026-06-16T03:30:00.000Z"), 600, "America/Toronto").status).toBe("open");
  });

  it("ranks feasible alternatives by driving time and keeps bounded reorder search", () => {
    const constraints = intentWith((value) => {
      value.routePreferences = [{ value: "minimize driving time", strength: "soft", target: null }];
    }).constraints;
    const make = (id: string, duration: number, feasibility: RouteAlternative["evaluation"]["feasibility"]): RouteAlternative => ({
      id,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [],
      route: route(10_000, duration),
      extraDistanceMeters: 0,
      extraDurationSeconds: 0,
      evaluation: {
        evaluations: [],
        conflicts: [],
        feasibility,
        canConfirm: feasibility === "feasible",
        requiresUnknownAcknowledgement: feasibility === "unknown",
        departureAt: clock.now().toISOString(),
        arrivalAt: clock.now().toISOString(),
        timezone: "America/Toronto",
        drivingDurationSeconds: duration,
        stopDurationSeconds: 0,
        waitingDurationSeconds: 0,
        tripDurationSeconds: duration,
        detourDistanceMeters: 0,
        detourDurationSeconds: 0,
        assumptions: [],
        rankingExplanation: null,
        arrivalDeadlineAt: null,
      },
    });
    const ranked = rankAlternatives([
      make("slow", 1_800, "feasible"),
      make("fast-infeasible", 900, "infeasible"),
      make("fast", 1_200, "feasible"),
    ], constraints);
    expect(ranked.map((item) => item.id)).toEqual(["fast", "slow", "fast-infeasible"]);
    expect(waypointPermutations(["A", "B", "C"]).length).toBe(6);
    expect(waypointPermutations(["A", "B", "C", "D"]).length).toBeLessThanOrEqual(6);
  });

  it("does not treat a missing baseline as a satisfied detour", () => {
    const intent = intentWith((value) => {
      value.maximumDetour = { value: "no more than 5 km", strength: "hard", target: null };
    });
    const result = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("c", "Cafe")],
      route: route(27_000, 2_100),
      baselineRoute: null,
      stopDurations: [],
      timezone: "America/Toronto",
      clock,
    });
    expect(result.evaluations.find((item) => item.constraintType === "maximum_detour_distance")?.status).toBe("unknown");
  });
});

describe("constraint extraction and multi-turn updates", () => {
  it("extracts hard deadlines and soft ranking preferences without converting hard to soft", () => {
    setClock(clock);
    const first = applyIntentExtraction(createEmptyTripIntent(), extractedIntent({
      destinationChange: { operation: "set", location: { text: "Airport", strength: "hard" } },
      preferenceChanges: [
        { category: "arrival_deadline", operation: "set", value: "by 10 AM", strength: "hard", target: null },
        { category: "route_preference", operation: "add", value: "minimize driving time", strength: "soft", target: null },
      ],
    }));
    expect(first.tripIntent.constraints.some((item) => item.type === "arrival_deadline" && item.strength === "hard")).toBe(true);
    expect(first.tripIntent.constraints.some((item) => item.type === "minimize_driving_time" && item.strength === "soft")).toBe(true);

    const softened = applyIntentExtraction(first.tripIntent, extractedIntent({
      intent: "modify_trip",
      preferenceChanges: [
        { category: "arrival_deadline", operation: "set", value: "around 10 AM if possible", strength: "soft", target: null },
      ],
    }));
    expect(softened.tripIntent.arrivalDeadline?.strength).toBe("hard");

    const relaxed = applyIntentExtraction(softened.tripIntent, extractedIntent({
      intent: "modify_trip",
      constraintChanges: [{
        operation: "relax",
        type: "arrival_deadline",
        strength: "soft",
        wording: "around 10 AM if possible",
        target: null,
        timestamp: null,
        durationSeconds: null,
        distanceMeters: null,
        amount: null,
        currency: null,
        rangeMeters: null,
      }],
    }));
    expect(relaxed.tripIntent.constraints.find((item) => item.type === "arrival_deadline")?.strength).toBe("soft");
  });

  it("preserves an unchanged deadline when a stop is removed", () => {
    setClock(clock);
    const current = createEmptyTripIntent();
    current.destination = { text: "Airport", strength: "hard" };
    current.arrivalDeadline = { value: "by 10 AM", strength: "hard", target: null };
    current.waypoints = [
      { location: { text: "Cafe", strength: "hard" }, stopDurationMinutes: 20 },
      { location: { text: "Pharmacy", strength: "hard" }, stopDurationMinutes: null },
    ];
    const update = applyIntentExtraction(normalizeTripConstraints(current, clock.now(), "UTC"), extractedIntent({
      intent: "modify_trip",
      waypointChanges: [{ operation: "remove", matchText: "Cafe", position: null, waypoint: null }],
    }));
    expect(update.tripIntent.arrivalDeadline?.value).toBe("by 10 AM");
    expect(update.tripIntent.waypoints.map((item) => item.location.text)).toEqual(["Pharmacy"]);
    expect(update.tripIntent.constraints.some((item) => item.type === "arrival_deadline")).toBe(true);
    expect(update.tripIntent.constraints.some((item) => item.type === "required_stop" && item.target === "Cafe")).toBe(false);
  });

  it("does not duplicate restated stops and keeps the requested order", () => {
    setClock(clock);
    const current = createEmptyTripIntent();
    current.origin = { text: "Home", strength: "hard" };
    current.destination = { text: "Airport", strength: "hard" };
    current.waypoints = [
      { location: { text: "Market", strength: "hard" }, stopDurationMinutes: 15 },
      { location: { text: "Museum", strength: "hard" }, stopDurationMinutes: 10 },
    ];
    const update = applyIntentExtraction(normalizeTripConstraints(current, clock.now(), "America/Toronto"), extractedIntent({
      intent: "modify_trip",
      waypointChanges: [
        { operation: "add", matchText: null, position: 1, waypoint: { location: { text: "Market", strength: "hard" }, stopDurationMinutes: 15 } },
        { operation: "add", matchText: null, position: 2, waypoint: { location: { text: "Museum", strength: "hard" }, stopDurationMinutes: 10 } },
      ],
    }));
    expect(update.tripIntent.waypoints.map((item) => item.location.text)).toEqual(["Market", "Museum"]);
    expect(update.tripIntent.constraints.filter((item) => item.type === "required_stop_order")).toHaveLength(1);
  });
});

describe("constraint evaluation details", () => {
  it("includes the deadline date when arrival and the deadline fall on different days", () => {
    setClock({ now: () => new Date("2026-06-15T16:00:00.000Z") });
    const intent = intentWith((value) => {
      value.arrivalDeadline = { value: "11:00 PM", strength: "hard", target: null };
    });
    const result = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [],
      route: route(800_000, 72_000),
      baselineRoute: route(800_000, 72_000),
      stopDurations: [],
      timezone: "America/Toronto",
      clock: { now: () => new Date("2026-06-15T16:00:00.000Z") },
    });
    expect(result.arrivalAt).toBe("2026-06-16T12:00:00.000Z");
    expect(result.arrivalDeadlineAt).toBe("2026-06-16T03:00:00.000Z");
    expect(result.evaluations.find((item) => item.constraintType === "arrival_deadline")?.explanation)
      .toContain("11:00 PM on Jun 15");
    expect(result.feasibility).toBe("infeasible");
  });

  it("marks a swapped required stop order as violated", () => {
    const intent = intentWith((value) => {
      value.waypoints = [
        { location: { text: "Market", strength: "hard" }, stopDurationMinutes: 15 },
        { location: { text: "Museum", strength: "hard" }, stopDurationMinutes: 10 },
      ];
    });
    const result = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("m", "Museum"), place("k", "Market")],
      route: route(24_000, 1_800, [
        { distanceMeters: 8_000, durationSeconds: 600, instructions: [] },
        { distanceMeters: 8_000, durationSeconds: 600, instructions: [] },
        { distanceMeters: 8_000, durationSeconds: 600, instructions: [] },
      ]),
      baselineRoute: route(20_000, 1_500),
      stopDurations: [
        { name: "Museum", durationSeconds: 600, isEstimate: false },
        { name: "Market", durationSeconds: 900, isEstimate: false },
      ],
      timezone: "America/Toronto",
      clock,
    });
    expect(result.evaluations.find((item) => item.constraintType === "required_stop_order")?.status).toBe("violated");
  });

  it("parses an evening deadline with the 2026 Vancouver permanent Pacific offset", () => {
    expect(zonedTimeToUtc(2026, 12, 22, 23, 0, "America/Vancouver").toISOString()).toBe("2026-12-23T06:00:00.000Z");
    const intent = intentWith((value) => {
      value.arrivalDeadline = { value: "11:00 PM", strength: "hard", target: null };
    });
    const result = evaluateConstraints({
      intent: normalizeTripConstraints(intent, new Date("2026-12-23T04:14:00.000Z"), "America/Vancouver"),
      origin: place("o", "Home", { timezone: "America/Vancouver" }),
      destination: place("d", "Airport", { timezone: "America/Vancouver" }),
      waypoints: [],
      route: route(24_000, 1_800),
      baselineRoute: route(24_000, 1_800),
      stopDurations: [],
      timezone: "America/Vancouver",
      clock: { now: () => new Date("2026-12-23T04:14:00.000Z") },
    });
    expect(result.departureAt).toBe("2026-12-23T04:14:00.000Z");
    expect(result.arrivalAt).toBe("2026-12-23T04:44:00.000Z");
    expect(result.arrivalDeadlineAt).toBe("2026-12-23T06:00:00.000Z");
    expect(result.evaluations.find((item) => item.constraintType === "arrival_deadline")?.explanation)
      .toContain("9:44 PM");
    expect(result.feasibility).toBe("feasible");
  });

  it("adds multiple user-specified stop durations into trip duration and arrival", () => {
    setClock(clock);
    const intent = intentWith((value) => {
      value.waypoints = [
        { location: { text: "Market", strength: "hard" }, stopDurationMinutes: 15 },
        { location: { text: "Museum", strength: "hard" }, stopDurationMinutes: 10 },
      ];
    });
    const result = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("k", "Market"), place("m", "Museum")],
      route: route(24_000, 1_800, [
        { distanceMeters: 8_000, durationSeconds: 600, instructions: [] },
        { distanceMeters: 8_000, durationSeconds: 600, instructions: [] },
        { distanceMeters: 8_000, durationSeconds: 600, instructions: [] },
      ]),
      baselineRoute: route(20_000, 1_500),
      stopDurations: [
        { name: "Market", durationSeconds: 900, isEstimate: false },
        { name: "Museum", durationSeconds: 600, isEstimate: false },
      ],
      timezone: "America/Toronto",
      clock,
    });
    expect(result.drivingDurationSeconds).toBe(1_800);
    expect(result.stopDurationSeconds).toBe(1_500);
    expect(result.tripDurationSeconds).toBe(3_300);
    expect(result.arrivalAt).toBe("2026-06-15T12:55:00.000Z");
    expect(result.evaluations.filter((item) => item.constraintType === "required_stop_duration").every((item) => item.status === "satisfied")).toBe(true);
  });

  it("uses an explicit departure timestamp and evaluates maximum trip duration", () => {
    const intent = intentWith((value) => {
      value.departureTime = { value: "2026-06-15T13:00:00.000Z", strength: "hard", target: null };
      value.maximumDuration = { value: "40 minutes", strength: "hard", target: null };
    });
    const result = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [],
      route: route(24_000, 1_800),
      baselineRoute: route(24_000, 1_800),
      stopDurations: [],
      timezone: "America/Toronto",
      clock,
    });
    expect(result.departureAt).toBe("2026-06-15T13:00:00.000Z");
    expect(result.arrivalAt).toBe("2026-06-15T13:30:00.000Z");
    expect(result.evaluations.find((item) => item.constraintType === "maximum_duration")?.status).toBe("satisfied");
    expect(result.evaluations.find((item) => item.constraintType === "departure_time")?.status).toBe("satisfied");

    const exceeded = evaluateConstraints({
      intent: intentWith((value) => {
        value.maximumDuration = { value: "20 minutes", strength: "hard", target: null };
      }),
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [],
      route: route(24_000, 1_800),
      baselineRoute: route(24_000, 1_800),
      stopDurations: [],
      timezone: "America/Toronto",
      clock,
    });
    expect(exceeded.evaluations.find((item) => item.constraintType === "maximum_duration")?.actualValue).toBe("1800 s");
    expect(exceeded.feasibility).toBe("infeasible");
  });

  it("compares known costs with a budget and marks an unreachable fuel range as violated", () => {
    const intent = intentWith((value) => {
      value.budget = { value: "under $40 CAD", strength: "hard", target: null };
      value.fuelRequirements = [{ value: "5 km remaining", strength: "hard", target: null }];
      value.waypoints = [{ location: { text: "Cafe", strength: "hard" }, stopDurationMinutes: 15 }];
    });
    const result = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("c", "Cafe")],
      route: route(20_000, 1_200, [
        { distanceMeters: 8_000, durationSeconds: 500, instructions: [] },
        { distanceMeters: 12_000, durationSeconds: 700, instructions: [] },
      ]),
      baselineRoute: route(18_000, 1_000),
      stopDurations: [{ name: "Cafe", durationSeconds: 900, isEstimate: false }],
      knownCosts: [{ label: "Cafe", amount: 18, currency: "CAD" }, { label: "Parking", amount: 12, currency: "CAD" }],
      timezone: "America/Toronto",
      clock,
    });
    expect(result.evaluations.find((item) => item.constraintType === "maximum_budget")?.actualValue).toBe("30 CAD");
    expect(result.evaluations.find((item) => item.constraintType === "maximum_budget")?.status).toBe("satisfied");
    expect(result.evaluations.find((item) => item.constraintType === "fuel_range")?.actualValue).toBe("8000 m");
    expect(result.evaluations.find((item) => item.constraintType === "fuel_range")?.status).toBe("violated");
    expect(result.feasibility).toBe("infeasible");

    const overBudget = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("c", "Cafe")],
      route: route(20_000, 1_200, [
        { distanceMeters: 4_000, durationSeconds: 250, instructions: [] },
        { distanceMeters: 16_000, durationSeconds: 950, instructions: [] },
      ]),
      baselineRoute: route(18_000, 1_000),
      stopDurations: [{ name: "Cafe", durationSeconds: 900, isEstimate: false }],
      knownCosts: [{ label: "Cafe", amount: 28, currency: "CAD" }, { label: "Parking", amount: 18, currency: "CAD" }],
      timezone: "America/Toronto",
      clock,
    });
    expect(overBudget.evaluations.find((item) => item.constraintType === "maximum_budget")?.status).toBe("violated");
  });

  it("detects a required stop duration that cannot fit inside the maximum trip duration", () => {
    const intent = intentWith((value) => {
      value.maximumDuration = { value: "25 minutes", strength: "hard", target: null };
      value.waypoints = [{ location: { text: "Cafe", strength: "hard" }, stopDurationMinutes: 20 }];
    });
    const result = evaluateConstraints({
      intent,
      origin: place("o", "Home"),
      destination: place("d", "Airport"),
      waypoints: [place("c", "Cafe")],
      route: route(24_000, 1_800, [
        { distanceMeters: 12_000, durationSeconds: 900, instructions: [] },
        { distanceMeters: 12_000, durationSeconds: 900, instructions: [] },
      ]),
      baselineRoute: route(20_000, 1_500),
      stopDurations: [{ name: "Cafe", durationSeconds: 1_200, isEstimate: false }],
      timezone: "America/Toronto",
      clock,
    });
    expect(result.tripDurationSeconds).toBe(3_000);
    expect(result.evaluations.find((item) => item.constraintType === "maximum_duration")?.status).toBe("violated");
    expect(result.evaluations.find((item) => item.constraintType === "required_stop_duration")?.status).toBe("satisfied");
    expect(result.feasibility).toBe("infeasible");
  });
});

