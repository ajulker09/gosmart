import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocationResult } from "@gosmart/shared";
import { AiChatService } from "../src/ai/ai-chat.service.js";
import { ConversationStore } from "../src/ai/conversation.store.js";
import { agentOrchestrator } from "../src/ai/agent-orchestrator.js";
import { conventionalPlan, extractedIntent, modelResult, planResult } from "./ai.fixtures.js";
import { geoapifyProvider } from "../src/places/geoapify.provider.js";
import { toolRegistry } from "../src/ai/tool-registry.js";
import { aiService, type IntentExtractionResult } from "../src/ai/ai.service.js";

const hard = (text: string) => ({ text, strength: "hard" as const });

function place(
  id: string,
  name: string,
  latitude: number,
  longitude: number,
  label: string,
): LocationResult {
  return { id, name, label, latitude, longitude, resultType: "amenity" };
}

const gps: LocationResult = {
  id: "gps:53.54,-113.49",
  label: "Current location",
  latitude: 53.54,
  longitude: -113.49,
  resultType: "gps",
};
const mallA = place("mall-a", "Southgate Mall", 53.48, -113.51, "Southgate Mall, Edmonton");
const mallB = place("mall-b", "West Edmonton Mall", 53.52, -113.62, "West Edmonton Mall, Edmonton");
const cafeNear = place("cafe-near", "Riverdale Cafe", 53.541, -113.492, "Riverdale Cafe, Edmonton");
const cafeFar = place("cafe-far", "Whyte Cafe", 53.518, -113.51, "Whyte Cafe, Edmonton");
const bakeryA = place("bakery-a", "North Bakery", 53.55, -113.49, "North Bakery, Edmonton");
const bakeryB = place("bakery-b", "South Bakery", 53.50, -113.50, "South Bakery, Edmonton");
const branchA = place("branch-a", "Prairie Coffee", 53.54, -113.50, "Prairie Coffee, Jasper Avenue");
const branchB = place("branch-b", "Prairie Coffee", 53.52, -113.53, "Prairie Coffee, Whyte Avenue");
const museum = place("museum", "River Valley Museum", 53.53, -113.50, "River Valley Museum, Edmonton");
const pharmacy = place("pharm", "Route Pharmacy", 53.60, -113.40, "Route Pharmacy, Edmonton");
const named = place("station", "Central Station", 53.545, -113.49, "Central Station, Edmonton");
const shortRoute = {
  geometry: { type: "MultiLineString" as const, coordinates: [[[-113.49, 53.54], [-113.51, 53.48]]] },
  distanceMeters: 4_000,
  durationSeconds: 480,
  legs: [],
};
const longRoute = { ...shortRoute, distanceMeters: 9_000, durationSeconds: 1_200 };

function scripted(results: IntentExtractionResult[]) {
  const store = new ConversationStore();
  const service = new AiChatService(
    store,
    async () => {
      const result = results.shift();
      if (!result) throw new Error("No scripted extraction result");
      return result;
    },
    (request) => agentOrchestrator.run(request),
  );
  return { service, store };
}

beforeEach(() => {
  vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue({
    ...gps, id: "reverse", label: "Downtown Edmonton", resultType: "street",
  });
  vi.spyOn(aiService, "generateExecutionPlan").mockImplementation(async (request) =>
    planResult(conventionalPlan(request.tripIntent, request.extraction)),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("intelligent clarification policy", () => {
  it("resumes a stored choice by ID and rejects replay and cross-session use", async () => {
    const extraction = extractedIntent({
      originUsesCurrentLocation: true,
      destinationChange: { operation: "set", location: hard("mall") },
      placeSearch: { query: "mall", mode: "nearby", role: "destination" },
      clarificationNeeded: true,
    });
    const execute = vi.spyOn(toolRegistry, "execute").mockImplementation(async name =>
      name === "search_nearby_places"
        ? { success: true, data: { candidates: [mallA, mallB] } }
        : { success: true, data: shortRoute });
    const { service } = scripted([modelResult(extraction)]);
    const asked = await service.chat("one", "user", "Find a mall", gps);
    const choices = asked.updatedState.choices!;
    expect(asked.message).not.toMatch(/\d+\./);
    expect(choices.map(item => item.option.kind)).toEqual(["place", "place", "delegate", "closest"]);
    const optionId = choices.find(c => c.candidateId === mallB.id)!.option.id;
    await expect(service.chat("other", "user", "choice", gps, { optionId })).rejects.toThrow();
    const answer = await service.chat("one", "user", "choice", gps, { optionId });
    expect(answer.proposal?.destination.id).toBe(mallB.id);
    expect(answer.usage.totalTokens).toBe(0);
    expect(execute.mock.calls.map(call => call[0])).toEqual(["search_nearby_places", "compute_route"]);
    await expect(service.chat("one", "user", "choice", gps, { optionId })).rejects.toThrow();
  });
  it("asks which generic destination to use and stores verified mall candidates", async () => {
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const query = String((raw as { query?: string }).query ?? "");
      if (name === "geocode_place") {
        return { success: true, data: { candidates: query.includes("mall") ? [mallA, mallB] : [named] } };
      }
      if (name === "compute_route") return { success: true, data: shortRoute };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const { service, store } = scripted([
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("the mall") },
        locationResolutions: [{ field: "destination", kind: "unspecified_preference", criteria: null, waypointIndex: null }],
        clarificationNeeded: true,
        clarificationQuestion: "Which mall would you like to visit? I can also find one nearby.",
      })),
    ]);

    const result = await service.chat("mall", "user", "I want to go to the mall.", gps);
    expect(result.proposal).toBeNull();
    expect(result.clarificationQuestion).toMatch(/Southgate Mall|West Edmonton Mall|mall/i);
    expect(store.get("mall").locations.find((location) => location.field === "destination")?.candidates).toHaveLength(2);
  });

  it("asks before choosing a generic coffee destination and proceeds when the nearest shop is requested", async () => {
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name) => {
      if (name === "search_nearby_places") return { success: true, data: { candidates: [cafeNear, cafeFar] } };
      if (name === "compute_route") return { success: true, data: shortRoute };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const { service } = scripted([
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("coffee") },
        placeSearch: { query: "coffee", mode: "nearby", role: "destination" },
        locationResolutions: [{ field: "destination", kind: "unspecified_preference", criteria: null, waypointIndex: null }],
        clarificationNeeded: true,
      })),
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("coffee shop") },
        placeSearch: { query: "coffee shop", mode: "nearby", role: "destination" },
        locationResolutions: [{ field: "destination", kind: "selection_criteria", criteria: "nearest", waypointIndex: null }],
        clarificationNeeded: false,
      })),
    ]);

    const asked = await service.chat("coffee", "user", "I want to get coffee.", gps);
    expect(asked.proposal).toBeNull();
    expect(asked.clarificationQuestion).toMatch(/Riverdale Cafe|Whyte Cafe|coffee/i);

    const nearest = await service.chat("coffee-nearest", "user", "Find me the nearest coffee shop.", gps);
    expect(nearest.clarificationQuestion).toBeNull();
    expect(nearest.proposal?.destination.id).toBe("cafe-near");
  });

  it("resolves an explicitly named destination and asks when a named business has distant branches", async () => {
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const query = String((raw as { query?: string }).query ?? "");
      if (name === "geocode_place") {
        const candidates = query.includes("Prairie Coffee") ? [branchA, branchB]
          : query.includes("Central Station") ? [named]
            : [];
        return { success: true, data: { candidates } };
      }
      if (name === "compute_route") return { success: true, data: shortRoute };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const { service } = scripted([
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("Central Station") },
        locationResolutions: [{ field: "destination", kind: "explicit", criteria: null, waypointIndex: null }],
      })),
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("Prairie Coffee") },
        locationResolutions: [{ field: "destination", kind: "ambiguous", criteria: null, waypointIndex: null }],
        clarificationNeeded: true,
      })),
    ]);

    const explicit = await service.chat("named", "user", "Take me to Central Station.", gps);
    expect(explicit.proposal?.destination.id).toBe("station");

    const branches = await service.chat("branches", "user", "Take me to Prairie Coffee.", gps);
    expect(branches.proposal).toBeNull();
    expect(branches.clarificationQuestion).toMatch(/Prairie Coffee|Jasper Avenue|Whyte Avenue/);
  });

  it("selects a delegated candidate and a closest candidate without geocoding again", async () => {
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name) => {
      if (name === "search_nearby_places") return { success: true, data: { candidates: [bakeryA, bakeryB] } };
      if (name === "compute_route") return { success: true, data: shortRoute };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const { service } = scripted([
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("bakery") },
        placeSearch: { query: "bakery", mode: "nearby", role: "destination" },
        locationResolutions: [{ field: "destination", kind: "unspecified_preference", criteria: null, waypointIndex: null }],
        clarificationNeeded: true,
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        answersPendingClarification: true,
        candidateSelection: { field: "destination", strategy: "delegate", candidateNumber: null, selectionText: null },
        locationResolutions: [{ field: "destination", kind: "delegated", criteria: null, waypointIndex: null }],
      })),
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("bakery") },
        placeSearch: { query: "bakery", mode: "nearby", role: "destination" },
        locationResolutions: [{ field: "destination", kind: "unspecified_preference", criteria: null, waypointIndex: null }],
        clarificationNeeded: true,
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        answersPendingClarification: true,
        candidateSelection: { field: "destination", strategy: "closest", candidateNumber: null, selectionText: null },
        locationResolutions: [{ field: "destination", kind: "selection_criteria", criteria: "nearest", waypointIndex: null }],
      })),
    ]);

    await service.chat("delegate", "user", "I need a bakery.", gps);
    vi.mocked(toolRegistry.execute).mockClear();
    const delegated = await service.chat("delegate", "user", "Any bakery is fine.", gps);
    expect(delegated.proposal).not.toBeNull();
    expect(vi.mocked(toolRegistry.execute).mock.calls.some((call) => call[0] === "search_nearby_places")).toBe(false);

    await service.chat("closest", "user", "Find a bakery.", gps);
    vi.mocked(toolRegistry.execute).mockClear();
    const closest = await service.chat("closest", "user", "Whichever is closest.", gps);
    expect(closest.proposal?.destination.id).toBe("bakery-a");
    expect(vi.mocked(toolRegistry.execute).mock.calls.some((call) => call[0] === "search_nearby_places")).toBe(false);
  });

  it("uses travel time when the user asks for the fastest option", async () => {
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      if (name === "search_nearby_places") return { success: true, data: { candidates: [cafeFar, cafeNear] } };
      if (name === "compute_route") {
        const destination = (raw as { destination: { latitude: number } }).destination;
        return { success: true, data: destination.latitude === cafeNear.latitude ? shortRoute : longRoute };
      }
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const { service } = scripted([
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("coffee shop") },
        placeSearch: { query: "coffee shop", mode: "nearby", role: "destination" },
        locationResolutions: [{ field: "destination", kind: "selection_criteria", criteria: "fastest", waypointIndex: null }],
      })),
    ]);
    const result = await service.chat("fastest", "user", "Take me to the fastest coffee shop from here.", gps);
    expect(result.proposal?.destination.id).toBe("cafe-near");
  });

  it("finds an along-route category stop and keeps an established nearest preference", async () => {
    const originPlace = place("origin", "Harbour Hotel", 53.54, -113.49, "Harbour Hotel, Edmonton");
    const destinationPlace = place("dest", "River Valley Museum", 53.53, -113.50, "River Valley Museum, Edmonton");
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const query = String((raw as { query?: string }).query ?? "");
      if (name === "geocode_place") {
        return { success: true, data: { candidates: query.includes("Harbour") ? [originPlace] : [destinationPlace] } };
      }
      if (name === "search_nearby_places") {
        return { success: true, data: { candidates: query.includes("pharmacy") ? [pharmacy] : [cafeNear] } };
      }
      if (name === "compute_route") return { success: true, data: shortRoute };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const store = new ConversationStore();
    const service = new AiChatService(
      store,
      async ({ message }) => {
        if (message.includes("pharmacy")) {
          return modelResult(extractedIntent({
            originChange: { operation: "set", location: hard("Harbour Hotel") },
            destinationChange: { operation: "set", location: hard("River Valley Museum") },
            waypointChanges: [{ operation: "add", matchText: null, position: 1, waypoint: { location: hard("pharmacy"), stopDurationMinutes: null } }],
            placeSearch: { query: "pharmacy", mode: "along_route", role: "waypoint" },
            locationResolutions: [
              { field: "destination", kind: "explicit", criteria: null, waypointIndex: null },
              { field: "waypoint", kind: "selection_criteria", criteria: "along_route", waypointIndex: 0 },
            ],
          }));
        }
        return modelResult(extractedIntent({
          originUsesCurrentLocation: true,
          destinationChange: { operation: "set", location: hard("coffee shop") },
          placeSearch: { query: "coffee shop", mode: "nearby", role: "destination" },
          locationResolutions: [{ field: "destination", kind: "selection_criteria", criteria: "nearest", waypointIndex: null }],
        }));
      },
      (request) => agentOrchestrator.run(request),
    );

    const along = await service.chat("along", "user", "Find a pharmacy along the way from Harbour Hotel to River Valley Museum.", null);
    expect(along.proposal?.waypoints[0]?.id).toBe("pharm");

    const first = await service.chat("pref", "user", "Find me the nearest coffee shop.", gps);
    expect(first.proposal?.destination.id).toBe("cafe-near");
    const again = await service.chat("pref", "user", "Keep looking for the nearest coffee shop.", gps);
    expect(again.proposal?.destination.id).toBe("cafe-near");
    expect(store.get("pref").tripIntent.destinationSelection?.criteria).toBe("nearest");
  });

  it("does not auto-select after an unanswered clarification and can change destination later", async () => {
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const query = String((raw as { query?: string }).query ?? "");
      if (name === "geocode_place") {
        return { success: true, data: { candidates: query.includes("mall") ? [mallA, mallB] : [museum] } };
      }
      if (name === "compute_route") return { success: true, data: shortRoute };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const { service } = scripted([
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("the mall") },
        locationResolutions: [{ field: "destination", kind: "ambiguous", criteria: null, waypointIndex: null }],
        clarificationNeeded: true,
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        answersPendingClarification: false,
        clarificationNeeded: true,
        locationResolutions: [{ field: "destination", kind: "ambiguous", criteria: null, waypointIndex: null }],
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        answersPendingClarification: true,
        candidateSelection: { field: "destination", strategy: "choose", candidateNumber: null, selectionText: "Southgate Mall" },
        locationResolutions: [{ field: "destination", kind: "clarification_response", criteria: null, waypointIndex: null }],
      })),
      modelResult(extractedIntent({
        intent: "modify_trip",
        destinationChange: { operation: "set", location: hard("River Valley Museum") },
        locationResolutions: [{ field: "destination", kind: "explicit", criteria: null, waypointIndex: null }],
      })),
    ]);

    const first = await service.chat("loop", "user", "Take me to a mall.", gps);
    expect(first.proposal).toBeNull();
    const unanswered = await service.chat("loop", "user", "I'm not sure.", gps);
    expect(unanswered.proposal).toBeNull();
    expect(unanswered.clarificationQuestion).toBeTruthy();
    const chosen = await service.chat("loop", "user", "Southgate Mall.", gps);
    expect(chosen.proposal?.destination.id).toBe("mall-a");
    const changed = await service.chat("loop", "user", "Actually take me to River Valley Museum.", gps);
    expect(changed.proposal?.destination.id).toBe("museum");
    expect(changed.proposal?.origin.resultType).toBe("gps");
  });

  it("replaces a resolved generic destination when the user asks for a different category", async () => {
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const query = String((raw as { query?: string }).query ?? "");
      if (name === "search_nearby_places") {
        return { success: true, data: { candidates: query.includes("coffee") ? [cafeNear, cafeFar] : [mallA, mallB] } };
      }
      if (name === "compute_route") return { success: true, data: shortRoute };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const { service, store } = scripted([
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("the mall") },
        placeSearch: { query: "mall", mode: "nearby", role: "destination" },
        locationResolutions: [{ field: "destination", kind: "unspecified_preference", criteria: null, waypointIndex: null }],
        clarificationNeeded: true,
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        answersPendingClarification: true,
        candidateSelection: { field: "destination", strategy: "closest", candidateNumber: null, selectionText: null },
        locationResolutions: [{ field: "destination", kind: "selection_criteria", criteria: "nearest", waypointIndex: null }],
      })),
      modelResult(extractedIntent({
        intent: "modify_trip",
        destinationChange: { operation: "set", location: hard("coffee") },
        placeSearch: { query: "coffee", mode: "nearby", role: "destination" },
        locationResolutions: [{ field: "destination", kind: "unspecified_preference", criteria: null, waypointIndex: null }],
        clarificationNeeded: true,
      })),
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("coffee shop") },
        placeSearch: { query: "coffee shop", mode: "nearby", role: "destination" },
        locationResolutions: [{ field: "destination", kind: "selection_criteria", criteria: "nearest", waypointIndex: null }],
      })),
    ]);

    await service.chat("change", "user", "I want to go to the mall.", gps);
    const mall = await service.chat("change", "user", "Whichever is closest.", gps);
    expect(mall.proposal?.destination.id).toBe("mall-a");
    const coffee = await service.chat("change", "user", "I want to get coffee.", gps);
    expect(coffee.proposal).toBeNull();
    expect(coffee.tripIntent.destination?.text).toBe("coffee");
    expect(coffee.clarificationQuestion).toMatch(/Riverdale Cafe|Whyte Cafe|coffee/i);
    expect(store.get("change").locations.find((location) => location.field === "destination")?.status).toBe("ambiguous");
    const nearest = await service.chat("change", "user", "Find me the nearest coffee shop.", gps);
    expect(nearest.proposal?.destination.id).toBe("cafe-near");
  });
});
