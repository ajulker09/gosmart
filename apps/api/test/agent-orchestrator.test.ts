import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocationResult } from "@gosmart/shared";
import { AgentOrchestrator } from "../src/ai/agent-orchestrator.js";
import { createEmptyConversationState } from "../src/ai/conversation.store.js";
import { createEmptyTripIntent } from "../src/ai/ai.schemas.js";
import { geoapifyProvider } from "../src/places/geoapify.provider.js";
import { toolRegistry } from "../src/ai/tool-registry.js";
import { conventionalPlan, extractedIntent, planResult } from "./ai.fixtures.js";
import type { ExecutionPlan } from "../src/ai/execution-plan.js";

const hard = (text: string) => ({ text, strength: "hard" as const });

function place(id: string, name: string, latitude: number, longitude: number): LocationResult {
  return { id, name, label: `${name}, Example`, latitude, longitude, resultType: "amenity" };
}

const origin = place("origin-1", "Harbourfront", 43.64, -79.38);
const destination = place("dest-1", "Pearson Airport", 43.68, -79.63);
const route = {
  geometry: { type: "MultiLineString" as const, coordinates: [[[-79.38, 43.64], [-79.63, 43.68]]] },
  distanceMeters: 24_000,
  durationSeconds: 1_800,
  legs: [],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LLM-directed orchestrator", () => {
  it("executes tools in the order and with the dependencies of the generated plan", async () => {
    vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue(origin);
    const executed: string[] = [];
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      executed.push(name);
      if (name === "geocode_place") {
        const query = String((raw as { query: string }).query);
        return { success: true, data: { candidates: [query === "Harbourfront" ? origin : destination] } };
      }
      if (name === "compute_route") return { success: true, data: route };
      return { success: false, error: { code: "unauthorized", message: "unexpected", retryable: false } };
    });

    const intent = createEmptyTripIntent();
    intent.origin = hard("Harbourfront");
    intent.destination = hard("Pearson Airport");
    const extraction = extractedIntent({
      originChange: { operation: "set", location: hard("Harbourfront") },
      destinationChange: { operation: "set", location: hard("Pearson Airport") },
    });
    const destinationFirst: ExecutionPlan = {
      objective: "propose_route",
      rationale: "Resolve the destination before the origin, then route.",
      clarificationRequired: false,
      selectionAuthority: "proceed_explicit",
      steps: [
        {
          id: "dest",
          tool: "geocode_place",
          purpose: "Resolve destination first",
          dependsOn: [],
          arguments: {
            query: "Pearson Airport", field: "destination", waypointIndex: null, limit: 5,
            proximityFrom: "none", searchMode: null, includeWaypoints: null, placeName: null, category: null, requestedMinutes: null,
          },
        },
        {
          id: "origin",
          tool: "geocode_place",
          purpose: "Resolve origin after destination",
          dependsOn: ["dest"],
          arguments: {
            query: "Harbourfront", field: "origin", waypointIndex: null, limit: 5,
            proximityFrom: "none", searchMode: null, includeWaypoints: null, placeName: null, category: null, requestedMinutes: null,
          },
        },
        {
          id: "route",
          tool: "compute_route",
          purpose: "Route after both locations",
          dependsOn: ["dest", "origin"],
          arguments: {
            query: null, field: null, waypointIndex: null, limit: null,
            proximityFrom: null, searchMode: null, includeWaypoints: false, placeName: null, category: null, requestedMinutes: null,
          },
        },
      ],
    };

    const orchestrator = new AgentOrchestrator(async () => planResult(destinationFirst));
    const result = await orchestrator.run({
      userId: "user",
      message: "From Harbourfront to Pearson Airport",
      tripIntent: intent,
      extraction,
      state: createEmptyConversationState(),
      currentLocation: null,
      currentLocationCapturedAt: null,
      locationStatus: null,
    });

    expect(result.llmPlan?.steps.map((step) => step.id)).toEqual(["dest", "origin", "route"]);
    expect(executed).toEqual(["geocode_place", "geocode_place", "compute_route"]);
    expect(vi.mocked(toolRegistry.execute).mock.calls[0]?.[1]).toEqual(expect.objectContaining({ query: "Pearson Airport" }));
    expect(result.proposal?.destination.id).toBe("dest-1");
  });

  it("sends failed tool feedback back to the planner and executes the revised plan", async () => {
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      if (name === "geocode_place") {
        const query = String((raw as { query: string }).query);
        if (query === "Harbourfront") {
          return { success: false, error: { code: "timeout", message: "Tool execution timed out", retryable: true } };
        }
        return { success: true, data: { candidates: [query.includes("Harbour") ? origin : destination] } };
      }
      if (name === "compute_route") return { success: true, data: route };
      return { success: false, error: { code: "unauthorized", message: "unexpected", retryable: false } };
    });

    const intent = createEmptyTripIntent();
    intent.origin = hard("Harbourfront");
    intent.destination = hard("Pearson Airport");
    const extraction = extractedIntent({
      originChange: { operation: "set", location: hard("Harbourfront") },
      destinationChange: { operation: "set", location: hard("Pearson Airport") },
    });
    const revised = conventionalPlan(intent, extraction);
    revised.steps = revised.steps.map((step) =>
      step.arguments.field === "origin" ? { ...step, arguments: { ...step.arguments, query: "Harbourfront Toronto" } } : step,
    );

    const createPlan = vi.fn()
      .mockResolvedValueOnce(planResult(conventionalPlan(intent, extraction)))
      .mockResolvedValueOnce(planResult(revised));
    const orchestrator = new AgentOrchestrator(createPlan);
    const result = await orchestrator.run({
      userId: "user",
      message: "From Harbourfront to Pearson Airport",
      tripIntent: intent,
      extraction,
      state: createEmptyConversationState(),
      currentLocation: null,
      currentLocationCapturedAt: null,
      locationStatus: null,
    });

    expect(createPlan).toHaveBeenCalledTimes(2);
    expect(createPlan.mock.calls[1]?.[0].failures[0]).toEqual(expect.objectContaining({
      tool: "geocode_place",
      code: "timeout",
      retryable: true,
    }));
    expect(result.replanAttempts).toBe(1);
    expect(result.proposal?.origin.id).toBe("origin-1");
  });
});
