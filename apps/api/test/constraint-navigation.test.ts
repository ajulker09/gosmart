import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocationResult } from "@gosmart/shared";
import { AgentOrchestrator } from "../src/ai/agent-orchestrator.js";
import { createEmptyConversationState } from "../src/ai/conversation.store.js";
import { createEmptyTripIntent } from "../src/ai/ai.schemas.js";
import { geoapifyProvider } from "../src/places/geoapify.provider.js";
import { toolRegistry } from "../src/ai/tool-registry.js";
import { conventionalPlan, extractedIntent, planResult } from "./ai.fixtures.js";
import { resetClock, setClock } from "../src/ai/clock.js";
import { normalizeTripConstraints } from "../src/ai/constraint-normalize.js";
import { proposalService } from "../src/ai/proposal.service.js";
import { conversationStore, createEmptyConversationState as emptyState } from "../src/ai/conversation.store.js";

const hard = (text: string) => ({ text, strength: "hard" as const });

function place(id: string, name: string, latitude: number, longitude: number, extras: Partial<LocationResult> = {}): LocationResult {
  return { id, name, label: `${name}, Example`, latitude, longitude, resultType: "amenity", timezone: "America/Toronto", ...extras };
}

const origin = place("origin-1", "Harbourfront", 43.64, -79.38);
const destination = place("dest-1", "Pearson Airport", 43.68, -79.63);
const cafe = place("cafe-1", "Corner Cafe", 43.65, -79.4);
const farCafe = place("cafe-2", "Far Cafe", 43.7, -79.5);

function route(distanceMeters: number, durationSeconds: number, waypointCount = 0) {
  const legs = Array.from({ length: waypointCount + 1 }, () => ({
    distanceMeters: Math.round(distanceMeters / (waypointCount + 1)),
    durationSeconds: Math.round(durationSeconds / (waypointCount + 1)),
    instructions: [],
  }));
  return {
    geometry: { type: "MultiLineString" as const, coordinates: [[[-79.38, 43.64], [-79.63, 43.68]]] },
    distanceMeters,
    durationSeconds,
    legs,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  resetClock();
  conversationStore.clear();
});

describe("constraint-aware orchestration", () => {
  it("evaluates a feasible deadline with a specified stop duration", async () => {
    setClock({ now: () => new Date("2026-06-15T12:00:00.000Z") });
    vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue(origin);
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      if (name === "geocode_place") {
        const query = String((raw as { query: string }).query);
        if (query.includes("Harbour")) return { success: true, data: { candidates: [origin] } };
        if (query.includes("Cafe")) return { success: true, data: { candidates: [cafe] } };
        return { success: true, data: { candidates: [destination] } };
      }
      if (name === "compute_route") {
        const waypoints = (raw as { waypoints: unknown[] }).waypoints;
        return { success: true, data: waypoints.length > 0 ? route(27_000, 2_100, 1) : route(24_000, 1_800) };
      }
      if (name === "estimate_stop_duration") {
        return { success: true, data: { estimatedMinutes: 20, isEstimate: true, basis: "test" } };
      }
      return { success: false, error: { code: "unauthorized", message: "unexpected", retryable: false } };
    });

    const intent = normalizeTripConstraints({
      ...createEmptyTripIntent(),
      origin: hard("Harbourfront"),
      destination: hard("Pearson Airport"),
      waypoints: [{ location: hard("Corner Cafe"), stopDurationMinutes: 20 }],
      arrivalDeadline: { value: "10:00 AM", strength: "hard", target: null },
    }, new Date("2026-06-15T12:00:00.000Z"), "America/Toronto");
    const extraction = extractedIntent({
      originChange: { operation: "set", location: hard("Harbourfront") },
      destinationChange: { operation: "set", location: hard("Pearson Airport") },
    });
    const orchestrator = new AgentOrchestrator(async () => planResult(conventionalPlan(intent, extraction)));
    const result = await orchestrator.run({
      userId: "user",
      message: "Stop at the cafe for 20 minutes and arrive by 10 AM",
      tripIntent: intent,
      extraction,
      state: createEmptyConversationState(),
      currentLocation: null,
      currentLocationCapturedAt: null,
      locationStatus: null,
    });

    expect(result.proposal?.estimatedTripDurationSeconds).toBe(3_300);
    expect(result.proposal?.estimatedArrivalAt).toBe("2026-06-15T12:55:00.000Z");
    expect(result.proposal?.feasibility).toBe("feasible");
    expect(result.proposal?.canConfirm).toBe(true);
    expect(result.proposal?.constraintEvaluations?.some((item) => item.constraintType === "arrival_deadline" && item.status === "satisfied")).toBe(true);
  });

  it("replans when a generated plan omits a required stop", async () => {
    setClock({ now: () => new Date("2026-06-15T12:00:00.000Z") });
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      if (name === "geocode_place") {
        const query = String((raw as { query: string }).query);
        if (query.includes("Harbour")) return { success: true, data: { candidates: [origin] } };
        if (query.includes("Cafe")) return { success: true, data: { candidates: [cafe] } };
        return { success: true, data: { candidates: [destination] } };
      }
      if (name === "compute_route") {
        const waypoints = (raw as { waypoints: unknown[] }).waypoints;
        return { success: true, data: waypoints.length > 0 ? route(27_000, 2_100, 1) : route(24_000, 1_800) };
      }
      if (name === "estimate_stop_duration") {
        return { success: true, data: { estimatedMinutes: 20, isEstimate: true, basis: "test" } };
      }
      return { success: false, error: { code: "unauthorized", message: "unexpected", retryable: false } };
    });

    const intent = normalizeTripConstraints({
      ...createEmptyTripIntent(),
      origin: hard("Harbourfront"),
      destination: hard("Pearson Airport"),
      waypoints: [{ location: hard("Corner Cafe"), stopDurationMinutes: 20 }],
      arrivalDeadline: { value: "10:00 AM", strength: "hard", target: null },
    }, new Date("2026-06-15T12:00:00.000Z"), "America/Toronto");
    const extraction = extractedIntent({
      originChange: { operation: "set", location: hard("Harbourfront") },
      destinationChange: { operation: "set", location: hard("Pearson Airport") },
    });
    const incomplete = conventionalPlan({ ...intent, waypoints: [] }, extraction);
    const createPlan = vi.fn()
      .mockResolvedValueOnce(planResult(incomplete))
      .mockResolvedValue(planResult(conventionalPlan(intent, extraction)));
    const orchestrator = new AgentOrchestrator(createPlan);
    const result = await orchestrator.run({
      userId: "user",
      message: "Stop at the cafe for 20 minutes and arrive by 10 AM",
      tripIntent: intent,
      extraction,
      state: createEmptyConversationState(),
      currentLocation: null,
      currentLocationCapturedAt: null,
      locationStatus: null,
    });

    expect(createPlan.mock.calls.length).toBeGreaterThan(1);
    expect(result.proposal?.waypoints[0]?.id).toBe("cafe-1");
    expect(result.proposal?.estimatedTripDurationSeconds).toBe(3_300);
  });


  it("returns an infeasible proposal for an impossible deadline and blocks confirmation", async () => {
    setClock({ now: () => new Date("2026-06-15T12:00:00.000Z") });
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      if (name === "geocode_place") {
        const query = String((raw as { query: string }).query);
        return { success: true, data: { candidates: [query.includes("Harbour") ? origin : destination] } };
      }
      if (name === "compute_route") return { success: true, data: route(24_000, 1_800) };
      return { success: false, error: { code: "unauthorized", message: "unexpected", retryable: false } };
    });

    const intent = normalizeTripConstraints({
      ...createEmptyTripIntent(),
      origin: hard("Harbourfront"),
      destination: hard("Pearson Airport"),
      arrivalDeadline: { value: "8:10 AM", strength: "hard", target: null },
    }, new Date("2026-06-15T12:00:00.000Z"), "America/Toronto");
    const extraction = extractedIntent({
      originChange: { operation: "set", location: hard("Harbourfront") },
      destinationChange: { operation: "set", location: hard("Pearson Airport") },
    });
    const createPlan = vi.fn(async () => planResult(conventionalPlan(intent, extraction)));
    const orchestrator = new AgentOrchestrator(createPlan);
    const result = await orchestrator.run({
      userId: "user",
      message: "Arrive by 8:10 AM",
      tripIntent: intent,
      extraction,
      state: createEmptyConversationState(),
      currentLocation: null,
      currentLocationCapturedAt: null,
      locationStatus: null,
    });

    expect(result.proposal?.feasibility).toBe("infeasible");
    expect(result.proposal?.canConfirm).toBe(false);
    expect(createPlan.mock.calls.length).toBeGreaterThan(1);
    conversationStore.set("session", { ...emptyState(), proposal: result.proposal });
    await expect(proposalService.confirm("session", "user", result.proposal!.proposalId, result.proposal!.revision)).rejects.toThrow();
  });

  it("ranks along-route candidates with provider detours and keeps ordinary confirmation unchanged", async () => {
    setClock({ now: () => new Date("2026-06-15T12:00:00.000Z") });
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      if (name === "geocode_place") {
        const query = String((raw as { query: string }).query);
        return { success: true, data: { candidates: [query.includes("Harbour") ? origin : destination] } };
      }
      if (name === "search_nearby_places") {
        return { success: true, data: { candidates: [farCafe, cafe] } };
      }
      if (name === "compute_route") {
        const waypoints = (raw as { waypoints: Array<{ latitude: number }> }).waypoints;
        if (waypoints.length === 0) return { success: true, data: route(24_000, 1_800) };
        const cafeStop = waypoints.some((waypoint) => waypoint.latitude === cafe.latitude);
        return { success: true, data: cafeStop ? route(25_500, 1_980, 1) : route(30_000, 2_400, 1) };
      }
      if (name === "estimate_stop_duration") {
        return { success: true, data: { estimatedMinutes: 20, isEstimate: true, basis: "test" } };
      }
      return { success: false, error: { code: "unauthorized", message: "unexpected", retryable: false } };
    });

    const intent = normalizeTripConstraints({
      ...createEmptyTripIntent(),
      origin: hard("Harbourfront"),
      destination: hard("Pearson Airport"),
      waypoints: [{ location: hard("coffee"), stopDurationMinutes: null }],
      maximumDetour: { value: "no more than 10 minutes", strength: "hard", target: null },
      routePreferences: [{ value: "minimize driving time", strength: "soft", target: null }],
    }, new Date("2026-06-15T12:00:00.000Z"), "America/Toronto");
    const extraction = extractedIntent({
      originChange: { operation: "set", location: hard("Harbourfront") },
      destinationChange: { operation: "set", location: hard("Pearson Airport") },
      placeSearch: { query: "coffee", mode: "along_route", role: "waypoint" },
      locationResolutions: [{ field: "waypoint", kind: "selection_criteria", criteria: "along_route", waypointIndex: 0 }],
    });
    const orchestrator = new AgentOrchestrator(async () => planResult(conventionalPlan(intent, extraction)));
    const result = await orchestrator.run({
      userId: "user",
      message: "Find coffee along the way with no more than 10 extra minutes",
      tripIntent: intent,
      extraction,
      state: createEmptyConversationState(),
      currentLocation: null,
      currentLocationCapturedAt: null,
      locationStatus: null,
    });

    expect(result.proposal?.waypoints[0]?.id).toBe("cafe-1");
    expect(result.proposal?.detourDurationSeconds).toBe(180);
    expect(result.proposal?.constraintEvaluations?.find((item) => item.constraintType === "maximum_detour_duration")?.status).toBe("satisfied");
    expect(result.constraintDiagnostics?.alternativesEvaluated).toBeGreaterThan(0);
  });
});
