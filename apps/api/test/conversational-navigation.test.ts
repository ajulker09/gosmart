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

function place(id: string, name: string, latitude: number, longitude: number, label: string): LocationResult {
  return { id, name, label, latitude, longitude, resultType: "amenity" };
}

const mallA = place("mall-a", "Harbour Mall", 44.65, -63.57, "Harbour Mall, Halifax");
const mallB = place("mall-b", "West End Mall", 44.65, -63.62, "West End Mall, Halifax");
const campusA = place("campus-a", "Coastal University", 44.637, -63.591, "1 Arctic Avenue, Halifax");
const campusB = place("campus-b", "Coastal University", 44.655, -63.620, "Mount Campus Road, Halifax");
const gps: LocationResult = {
  id: "gps:44.648,-63.575",
  label: "Current location",
  latitude: 44.648,
  longitude: -63.575,
  resultType: "gps",
};
const route = {
  geometry: { type: "MultiLineString" as const, coordinates: [[[-63.575, 44.648], [-63.57, 44.65]]] },
  distanceMeters: 1800,
  durationSeconds: 360,
  legs: [],
};

function scriptedService(results: IntentExtractionResult[]) {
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
  vi.spyOn(aiService, "generateExecutionPlan").mockImplementation(async (request) =>
    planResult(conventionalPlan(request.tripIntent, request.extraction)),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("conversational navigation regressions", () => {
  it("replays the reported ambiguity loop without re-asking after a stored selection", async () => {
    vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue({
      ...gps, id: "reverse", label: "Downtown Halifax", resultType: "street",
    });
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const args = raw as { query?: string };
      if (name === "geocode_place") {
        const candidates = args.query === "the mall"
          ? [mallA, mallB]
          : args.query === "Avalon Mall" || args.query === "Harbour Mall"
            ? [mallA]
            : args.query === "Coastal University" || args.query === "Memorial University"
              ? [campusA, campusB]
              : [];
        return { success: true, data: { candidates } };
      }
      if (name === "compute_route") return { success: true, data: route };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });

    const { service, store } = scriptedService([
      modelResult(extractedIntent({ destinationChange: { operation: "set", location: hard("the mall") } })),
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("Harbour Mall") },
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        originChange: { operation: "set", location: hard("Coastal University") },
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        answersPendingClarification: true,
        candidateSelection: { field: "origin", strategy: "delegate", candidateNumber: null, selectionText: null },
      })),
    ]);

    const first = await service.chat("session-a", "user-a", "Go to the mall.", null);
    expect(first.locationRequest).toEqual({ purpose: "origin" });

    const second = await service.chat("session-a", "user-a", "Go to the mall.", gps, {
      continuePlanning: true,
      locationStatus: "resolved",
      currentLocationCapturedAt: new Date().toISOString(),
    });
    expect(second.clarificationQuestion).toMatch(/mall/i);

    const third = await service.chat("session-a", "user-a", "Use my location and Harbour Mall.", gps);
    expect(third.proposal?.destination.id).toBe("mall-a");

    const fourth = await service.chat("session-a", "user-a", "Coastal University.", gps);
    expect(fourth.clarificationQuestion).toMatch(/Coastal University/);
    const stored = store.get("session-a").locations.find((location) => location.field === "origin");
    expect(stored?.status).toBe("ambiguous");

    const fifth = await service.chat("session-a", "user-a", "Choose anyone.", gps);
    expect(fifth.proposal).not.toBeNull();
    expect(fifth.clarificationQuestion).toBeNull();
    expect(fifth.message).toMatch(/I'll use/);
  });

  it("replays the reported mall and university ambiguity loop with stored candidates", async () => {
    const avalon = place("avalon", "Avalon Mall", 47.56, -52.75, "Avalon Mall, St. John's");
    const village = place("village", "Village Mall", 47.53, -52.78, "Village Mall, St. John's");
    const arctic = place("arctic", "Memorial University", 47.572, -52.733, "Memorial University, 1 Arctic Avenue");
    const mountScio = place("mount", "Memorial University", 47.58, -52.74, "Memorial University, Mount Scio Road");
    vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue({
      ...gps, id: "reverse", label: "Downtown St. John's", resultType: "street",
    });
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const args = raw as { query?: string };
      if (name === "geocode_place") {
        const query = args.query ?? "";
        const candidates = query === "the mall" ? [avalon, village]
          : query.includes("Avalon Mall") ? [avalon]
            : query.includes("Memorial University") ? [arctic, mountScio]
              : [];
        return { success: true, data: { candidates } };
      }
      if (name === "compute_route") return { success: true, data: route };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });

    const { service, store } = scriptedService([
      modelResult(extractedIntent({ destinationChange: { operation: "set", location: hard("the mall") } })),
      modelResult(extractedIntent({
        originUsesCurrentLocation: true,
        destinationChange: { operation: "set", location: hard("Avalon Mall") },
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        originUsesCurrentLocation: true,
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        originChange: { operation: "set", location: hard("Memorial University") },
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        answersPendingClarification: true,
        candidateSelection: { field: "origin", strategy: "delegate", candidateNumber: null, selectionText: null },
      })),
    ]);

    const first = await service.chat("loop", "user-a", "Go to the mall.", null);
    expect(first.locationRequest).toEqual({ purpose: "origin" });
    const second = await service.chat("loop", "user-a", "Go to the mall.", gps, {
      continuePlanning: true,
      locationStatus: "resolved",
      currentLocationCapturedAt: new Date().toISOString(),
    });
    expect(second.clarificationQuestion).toMatch(/mall/i);
    const third = await service.chat("loop", "user-a", "Use my location and Avalon Mall.", gps);
    expect(third.proposal?.destination.id).toBe("avalon");
    const fourth = await service.chat("loop", "user-a", "Use my current location as the starting point.", gps);
    expect(fourth.proposal?.origin.resultType).toBe("gps");
    const fifth = await service.chat("loop", "user-a", "Memorial University.", gps);
    expect(fifth.clarificationQuestion).toMatch(/Memorial University/);
    expect(store.get("loop").locations.find((location) => location.field === "origin")?.status).toBe("ambiguous");
    vi.mocked(toolRegistry.execute).mockClear();
    const sixth = await service.chat("loop", "user-a", "Choose anyone.", gps);
    expect(sixth.proposal).not.toBeNull();
    expect(sixth.clarificationQuestion).toBeNull();
    expect(vi.mocked(toolRegistry.execute).mock.calls.some((call) =>
      call[0] === "geocode_place" && String((call[1] as { query?: string }).query).includes("Memorial University"),
    )).toBe(false);
  });

  it("adds, replaces, and removes waypoints while preserving verified origin and destination", async () => {
    vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue(null);
    const originPlace = place("origin", "Harbour Hotel", 43.64, -79.38, "Harbour Hotel, Toronto");
    const destinationPlace = place("dest", "Union Station", 43.65, -79.38, "Union Station, Toronto");
    const cafe = place("cafe", "King Street Cafe", 43.65, -79.39, "King Street Cafe, Toronto");
    const pharmacy = place("pharm", "Bay Street Pharmacy", 43.65, -79.38, "Bay Street Pharmacy, Toronto");
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const args = raw as { query?: string };
      if (name === "geocode_place") {
        const candidates = args.query === "Harbour Hotel" ? [originPlace]
          : args.query === "Union Station" ? [destinationPlace]
            : args.query === "King Street Cafe" ? [cafe]
              : args.query === "Bay Street Pharmacy" ? [pharmacy]
                : [];
        return { success: true, data: { candidates } };
      }
      if (name === "compute_route") return { success: true, data: route };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const store = new ConversationStore();
    const service = new AiChatService(
      store,
      async ({ message }) => {
        if (message.includes("Harbour Hotel")) {
          return modelResult(extractedIntent({
            originChange: { operation: "set", location: hard("Harbour Hotel") },
            destinationChange: { operation: "set", location: hard("Union Station") },
          }));
        }
        if (message.includes("add")) {
          return modelResult(extractedIntent({
            intent: "modify_trip",
            waypointChanges: [{ operation: "add", matchText: null, position: null, waypoint: { location: hard("King Street Cafe"), stopDurationMinutes: null } }],
          }));
        }
        if (message.includes("replace")) {
          return modelResult(extractedIntent({
            intent: "modify_trip",
            waypointChanges: [{ operation: "replace", matchText: "King Street Cafe", position: null, waypoint: { location: hard("Bay Street Pharmacy"), stopDurationMinutes: null } }],
          }));
        }
        return modelResult(extractedIntent({
          intent: "modify_trip",
          waypointChanges: [{ operation: "remove", matchText: "Bay Street Pharmacy", position: null, waypoint: null }],
        }));
      },
      (request) => agentOrchestrator.run(request),
    );

    const planned = await service.chat("trip", "user", "From Harbour Hotel to Union Station", null);
    expect(planned.proposal?.origin.id).toBe("origin");
    const added = await service.chat("trip", "user", "add King Street Cafe as a stop", null);
    expect(added.proposal?.waypoints[0]?.id).toBe("cafe");
    expect(added.proposal?.origin.id).toBe("origin");
    const replaced = await service.chat("trip", "user", "replace King Street Cafe with Bay Street Pharmacy", null);
    expect(replaced.proposal?.waypoints[0]?.id).toBe("pharm");
    const removed = await service.chat("trip", "user", "remove Bay Street Pharmacy", null);
    expect(removed.proposal?.waypoints).toEqual([]);
    expect(removed.proposal?.destination.id).toBe("dest");
  });

  it("replaces a category stop by its resolved name and remaps a remaining verified stop", async () => {
    vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue(null);
    const originPlace = place("origin", "Harbour Hotel", 43.64, -79.38, "Harbour Hotel, Toronto");
    const destinationPlace = place("dest", "Union Station", 43.65, -79.38, "Union Station, Toronto");
    const cafe = place("cafe", "Corner Cafe", 43.65, -79.39, "Corner Cafe, Toronto");
    const station = place("gas", "Route Fuel", 43.66, -79.40, "Route Fuel, Toronto");
    const pharmacy = place("pharm", "Bay Street Pharmacy", 43.65, -79.38, "Bay Street Pharmacy, Toronto");
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const args = raw as { query?: string };
      if (name === "geocode_place") {
        const candidates = args.query === "Harbour Hotel" ? [originPlace]
          : args.query === "Union Station" ? [destinationPlace]
            : args.query === "Bay Street Pharmacy" ? [pharmacy]
              : [];
        return { success: true, data: { candidates } };
      }
      if (name === "search_nearby_places") {
        return { success: true, data: { candidates: args.query === "gas station" ? [station] : [cafe] } };
      }
      if (name === "compute_route") return { success: true, data: route };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const store = new ConversationStore();
    const service = new AiChatService(
      store,
      async ({ message }) => {
        if (message.includes("Harbour Hotel")) {
          return modelResult(extractedIntent({
            originChange: { operation: "set", location: hard("Harbour Hotel") },
            destinationChange: { operation: "set", location: hard("Union Station") },
            waypointChanges: [{ operation: "add", matchText: null, position: null, waypoint: { location: hard("coffee shop"), stopDurationMinutes: null } }],
            placeSearch: { query: "coffee shop", mode: "along_route", role: "waypoint" },
          }));
        }
        if (message.includes("Replace")) {
          return modelResult(extractedIntent({
            intent: "modify_trip",
            waypointChanges: [{ operation: "replace", matchText: "Corner Cafe", position: null, waypoint: { location: hard("gas station"), stopDurationMinutes: null } }],
            placeSearch: { query: "gas station", mode: "along_route", role: "waypoint" },
          }));
        }
        if (message.includes("Add")) {
          return modelResult(extractedIntent({
            intent: "modify_trip",
            waypointChanges: [{ operation: "add", matchText: null, position: null, waypoint: { location: hard("Bay Street Pharmacy"), stopDurationMinutes: null } }],
          }));
        }
        return modelResult(extractedIntent({
          intent: "modify_trip",
          waypointChanges: [{ operation: "remove", matchText: "Route Fuel", position: null, waypoint: null }],
        }));
      },
      (request) => agentOrchestrator.run(request),
    );

    const planned = await service.chat("trip", "user", "From Harbour Hotel to Union Station with a coffee shop along the way", null);
    expect(planned.proposal?.waypoints.map((waypoint) => waypoint.id)).toEqual(["cafe"]);
    const replaced = await service.chat("trip", "user", "Replace the Corner Cafe stop with a gas station", null);
    expect(replaced.tripIntent.waypoints.map((waypoint) => waypoint.location.text)).toEqual(["gas station"]);
    expect(replaced.proposal?.waypoints.map((waypoint) => waypoint.id)).toEqual(["gas"]);
    expect(replaced.proposal?.origin.id).toBe("origin");
    const added = await service.chat("trip", "user", "Add Bay Street Pharmacy as a stop", null);
    expect(added.proposal?.waypoints.map((waypoint) => waypoint.id)).toEqual(["gas", "pharm"]);
    vi.mocked(toolRegistry.execute).mockClear();
    const removed = await service.chat("trip", "user", "Remove the Route Fuel stop", null);
    expect(removed.proposal?.waypoints.map((waypoint) => waypoint.id)).toEqual(["pharm"]);
    expect(vi.mocked(toolRegistry.execute).mock.calls.some((call) =>
      call[0] === "geocode_place" && (call[1] as { query?: string }).query === "Bay Street Pharmacy",
    )).toBe(false);
  });

  it("keeps sessions isolated and reuses verified locations after a destination change", async () => {
    vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue(null);
    const paris = place("paris", "Louvre Museum", 48.86, 2.34, "Louvre Museum, Paris");
    const berlin = place("berlin", "Brandenburg Gate", 52.52, 13.38, "Brandenburg Gate, Berlin");
    const hotel = place("hotel", "Canal Hotel", 52.37, 4.90, "Canal Hotel, Amsterdam");
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const args = raw as { query?: string };
      if (name === "geocode_place") {
        const candidates = args.query === "Louvre Museum" ? [paris]
          : args.query === "Brandenburg Gate" ? [berlin]
            : args.query === "Canal Hotel" ? [hotel]
              : [];
        return { success: true, data: { candidates } };
      }
      if (name === "compute_route") return { success: true, data: route };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });

    const store = new ConversationStore();
    const service = new AiChatService(
      store,
      async ({ message, currentTripIntent }) => {
        if (message.includes("Louvre")) {
          return modelResult(extractedIntent({
            originChange: { operation: "set", location: hard("Canal Hotel") },
            destinationChange: { operation: "set", location: hard("Louvre Museum") },
          }));
        }
        if (message.includes("Brandenburg")) {
          return modelResult(extractedIntent({
            intent: "modify_trip",
            destinationChange: { operation: "set", location: hard("Brandenburg Gate") },
          }));
        }
        return modelResult(extractedIntent({
          destinationChange: { operation: "set", location: hard(currentTripIntent.destination?.text ?? "Canal Hotel") },
        }));
      },
      (request) => agentOrchestrator.run(request),
    );

    const first = await service.chat("session-a", "user-a", "From Canal Hotel to the Louvre Museum", null);
    expect(first.proposal?.origin.id).toBe("hotel");
    await service.chat("session-b", "user-b", "Take me to Canal Hotel", null);
    expect(store.get("session-b").tripIntent.origin?.text).not.toBe("Canal Hotel");

    const changed = await service.chat("session-a", "user-a", "Change the destination to Brandenburg Gate", null);
    expect(changed.proposal?.origin.id).toBe("hotel");
    expect(changed.proposal?.destination.id).toBe("berlin");
    expect(changed.tripIntent.origin?.text).toBe("Canal Hotel");
  });

  it("keeps the original query and destination when a clarification answer rewrites the origin to a stored address", async () => {
    const edmonton = place("edm", "Riverside University", 53.57, -113.52, "Riverside University, Edmonton");
    edmonton.city = "Edmonton";
    const downtown = place("downtown", "Riverside University", 45.497, -73.579, "1455 Boulevard De Maisonneuve, Montreal");
    downtown.city = "Montreal";
    downtown.addressLine1 = "1455 Boulevard De Maisonneuve";
    const museumPlace = place("museum", "City Museum", 45.498, -73.579, "City Museum, Montreal");
    museumPlace.city = "Montreal";
    vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue(null);
    vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, raw) => {
      const args = raw as { query?: string };
      if (name === "geocode_place") {
        const query = args.query ?? "";
        const candidates = query.includes("Riverside University") ? [edmonton, downtown]
          : query.includes("City Museum") ? [museumPlace]
            : [];
        return { success: true, data: { candidates } };
      }
      if (name === "compute_route") return { success: true, data: route };
      return { success: false, error: { code: "unavailable", message: "unexpected", retryable: false } };
    });
    const { service, store } = scriptedService([
      modelResult(extractedIntent({
        originChange: { operation: "set", location: hard("Riverside University") },
        destinationChange: { operation: "set", location: hard("City Museum") },
      })),
      modelResult(extractedIntent({
        intent: "clarification",
        answersPendingClarification: true,
        originChange: { operation: "set", location: hard("1455 Boulevard De Maisonneuve") },
        candidateSelection: {
          field: "origin",
          strategy: "choose",
          candidateNumber: 1,
          selectionText: "1455 Boulevard De Maisonneuve",
        },
      })),
    ]);

    const first = await service.chat("clarify", "user-a", "From Riverside University to City Museum", gps);
    expect(first.clarificationQuestion).toMatch(/Riverside University/);
    vi.mocked(toolRegistry.execute).mockClear();
    const second = await service.chat("clarify", "user-a", "Use 1455 Boulevard De Maisonneuve.", gps);
    expect(second.tripIntent.origin?.text).toBe("Riverside University");
    expect(second.tripIntent.destination?.text).toBe("City Museum");
    expect(second.proposal?.origin.id).toBe("downtown");
    expect(second.proposal?.destination.id).toBe("museum");
    expect(store.get("clarify").locations.find((location) => location.field === "origin")?.selectedCandidateId).toBe("downtown");
    expect(vi.mocked(toolRegistry.execute).mock.calls.some((call) =>
      call[0] === "geocode_place" && String((call[1] as { query?: string }).query).includes("Riverside University"),
    )).toBe(false);
  });
});
