import { describe, expect, it, vi } from "vitest";
import type { LocationResult } from "@gosmart/shared";
import { AiChatService, StaleChoiceError } from "../src/ai/ai-chat.service.js";
import { MemoryConversationStore as ConversationStore } from "./conversation.fixture.js";
import { geoapifyProvider } from "../src/places/geoapify.provider.js";
import { RoutingProviderTimeoutError } from "../src/routes/geoapify-routing.provider.js";
import { routeService } from "../src/routes/routes.service.js";
import { call, deferred, scriptedModel, update } from "./ai.fixtures.js";

function place(name: string, longitude: number): LocationResult {
  return {
    id: name, name, label: `${name}, Halifax`, latitude: 44.65, longitude,
    resultType: "amenity", city: "Halifax", timezone: "America/Halifax",
  };
}

const gps = { ...place("Current location", -63.575), resultType: "gps" };
const mall = place("Harbour Mall", -63.57);
const otherMall = place("West End Mall", -63.62);
const home = place("Home", -63.56);
const office = place("Office", -63.59);
const cafe = place("Corner Cafe", -63.58);
const airport = place("Halifax Airport", -63.52);
const route = {
  geometry: { type: "MultiLineString" as const, coordinates: [[[-63.575, 44.65], [-63.57, 44.65]]] },
  distanceMeters: 1_800,
  durationSeconds: 360,
  legs: [{ distanceMeters: 1_800, durationSeconds: 360, instructions: [] }],
};

const getGps = () => call("get_current_location");
const geocode = (field: string) => call("geocode_place", { field });
const endpoints = { text: "", calls: [...geocode("origin").calls, ...geocode("destination").calls] };
const finishRoute = () => [call("compute_route"), call("evaluate_constraints"), call("present_trip")];

describe("conversational navigation", () => {
  it("keeps a failed waypoint replacement unresolved and clears the old proposal", async () => {
    vi.spyOn(geoapifyProvider, "forwardGeocode").mockImplementation(async query => [query === "Home" ? home : office]);
    vi.spyOn(geoapifyProvider, "searchNearbyPlaces").mockImplementation(async query => query === "Corner Cafe" ? [cafe] : []);
    vi.spyOn(routeService, "compute").mockImplementation(async ({ waypoints }) => ({
      ...route, legs: Array.from({ length: waypoints.length + 1 }, () => route.legs[0]!),
    }));
    const store = new ConversationStore();
    const service = new AiChatService(store, scriptedModel(
      update({ edits: [
        { action: "set", field: "origin", query: "Home" },
        { action: "set", field: "destination", query: "Office" },
        { action: "add", field: "stop", query: "Corner Cafe" },
      ] }),
      endpoints, async ({ state }) => geocode(state.draft.stops[0]!.id), ...finishRoute(),
      async ({ state }) => update({ edits: [{ action: "set", field: state.draft.stops[0]!.id, query: "Missing Shop" }] }),
      async ({ state }) => geocode(state.draft.stops[0]!.id),
      { calls: [], text: "Here is your route." },
    ));
    const first = await service.chat("s", "u", "Home to Office via Corner Cafe", null);
    expect(first.proposal?.waypoints[0]?.id).toBe(cafe.id);
    const id = store.get("s").draft.stops[0]!.id;
    const changed = await service.chat("s", "u", "Replace Corner Cafe with Missing Shop", null);
    expect(changed.proposal).toBeNull();
    expect(changed.clarificationQuestion).toContain("Missing Shop");
    expect(store.get("s")).toMatchObject({
      route: null, baseline: null, proposal: null, alternatives: [],
      draft: { stops: [{ id, query: "Missing Shop", selected: null, candidates: [] }] },
    });
  });

  it("finishes a verified trip after a text-only reply and reuses it on a navigation request", async () => {
    const lookup = vi.spyOn(geoapifyProvider, "forwardGeocode").mockResolvedValue([
      mall, place("Harbour Mall Annex", -63.58),
    ]);
    const compute = vi.spyOn(routeService, "compute").mockResolvedValue(route);
    const refusal = { calls: [], text: "I can’t start turn-by-turn navigation from here." };
    const service = new AiChatService(new ConversationStore(), scriptedModel(
      update({ edits: [{ action: "set", field: "destination", query: "Harbour Mall" }] }),
      geocode("destination"), refusal, refusal, refusal,
    ));
    const first = await service.chat("s", "u", "Navigate to Harbour Mall", gps);
    expect(first.proposal).toMatchObject({ origin: gps, destination: mall, canConfirm: true });
    const again = await service.chat("s", "u", "Start navigation to Harbour Mall", null);
    expect(again.proposal).toEqual(first.proposal);
    expect(again.message).not.toContain("can’t start");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(compute).toHaveBeenCalledTimes(1);
    const changed = await service.chat("s", "u", "Navigate to West End Mall", null);
    expect(changed.proposal).toBeNull();
  });

  it("requests consent after destination verification and completes after the browser callback", async () => {
    const lookup = vi.spyOn(geoapifyProvider, "forwardGeocode").mockResolvedValue([office]);
    vi.spyOn(routeService, "compute").mockResolvedValue(route);
    const service = new AiChatService(new ConversationStore(), scriptedModel(
      update({ edits: [{ action: "set", field: "destination", query: "Office" }] }),
      geocode("destination"),
      call("ask_user", { field: "destination", question: "Are you sure?" }),
      call("compute_route"),
      { calls: [], text: "I can't start navigation here." },
    ));
    const first = await service.chat("s", "u", "Navigate to Office", null);
    expect(first.clarificationQuestion).toBe("Can I use your current location?");
    expect((await service.chat("s", "u", "Yes", null)).locationRequest).toEqual({ purpose: "origin" });
    const resumed = await service.chat("s", "u", "Yes", gps, { continuePlanning: true, locationStatus: "resolved" });
    expect(resumed.proposal).toMatchObject({ origin: gps, destination: office, canConfirm: true });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("does not present a previous proposal when the replacement edit failed", async () => {
    vi.spyOn(geoapifyProvider, "forwardGeocode").mockResolvedValue([mall]);
    vi.spyOn(routeService, "compute").mockResolvedValue(route);
    const service = new AiChatService(new ConversationStore(), scriptedModel(
      update({ edits: [{ action: "set", field: "destination", query: "Harbour Mall" }] }),
      geocode("destination"), getGps(), ...finishRoute(),
      update({ edits: [{ action: "set", field: "destination", query: "Office, Halifax" }] }),
      call("ask_user", { field: "destination", question: "Which office?" }),
    ));
    await service.chat("s", "u", "Navigate to Harbour Mall", gps);
    const result = await service.chat("s", "u", "Navigate to Office", null);
    expect(result.proposal).toBeNull();
    expect(result.clarificationQuestion).toBe("Which office?");
  });

  it("resumes after GPS permission and a stored candidate choice without repeating the search", async () => {
    const nearby = vi.spyOn(geoapifyProvider, "searchNearbyPlaces").mockResolvedValue([mall, otherMall]);
    const geocodeOrigin = vi.spyOn(geoapifyProvider, "forwardGeocode").mockResolvedValue([]);
    vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue(home);
    const compute = vi.spyOn(routeService, "compute").mockResolvedValue(route);
    const store = new ConversationStore();
    const model = scriptedModel(
      update({ edits: [
        { action: "set", field: "origin", selection: "gps" },
        { action: "set", field: "destination", query: "mall", selection: "ask" },
      ] }),
      getGps(),
      async (_, previous) => {
        expect(previous[0]?.call.name).toBe("get_current_location");
        expect(previous[0]?.result.ok).toBe(true);
        return call("search_nearby_places", { field: "destination" });
      },
      call("ask_user", { field: "destination", question: "Which mall?" }),
      ...finishRoute(),
    );
    const service = new AiChatService(store, model);
    const message = "Go to the mall";
    const first = await service.chat("s", "u", message, null);
    expect(first.locationRequest).toBeNull();
    expect(first.clarificationQuestion).toBe("Can I use your current location?");
    const consent = await service.chat("s", "u", "Yes", null);
    expect(consent.locationRequest).toEqual({ purpose: "origin" });
    const second = await service.chat("s", "u", "Yes", gps, {
      continuePlanning: true, locationStatus: "resolved", currentLocationCapturedAt: new Date().toISOString(),
    });
    expect(second.clarificationQuestion).toBe("Which mall?");
    expect(second.proposal).toBeNull();
    expect(store.get("s").history).toHaveLength(4);
    const option = second.options?.find(choice => choice.label.includes("Harbour Mall"));
    expect(option).toBeDefined();
    const choice = { optionId: option!.id };
    await expect(service.chat("other", "u", "Harbour Mall", null, choice)).rejects.toBeInstanceOf(StaleChoiceError);
    expect(store.get("s").gps?.location).toMatchObject({ latitude: gps.latitude, longitude: gps.longitude });
    expect(second.messages).toMatchObject([{ role: "assistant", position: 4, content: "Which mall?" }]);
    const selected = await service.chat("s", "u", "Harbour Mall", gps, choice);
    expect(selected.proposal?.destination.id).toBe(mall.id);
    expect(selected.clarificationQuestion).toBeNull();
    expect(compute.mock.calls[0]?.[0].origin).toMatchObject({ latitude: gps.latitude, longitude: gps.longitude });
    expect(nearby).toHaveBeenCalledTimes(1);
    expect(geocodeOrigin).not.toHaveBeenCalled();
    await expect(service.chat("s", "u", "Harbour Mall", null, choice)).rejects.toBeInstanceOf(StaleChoiceError);
  });

  it("drops a stale GPS origin while keeping the pending candidate choice", async () => {
    vi.spyOn(geoapifyProvider, "searchNearbyPlaces").mockResolvedValue([mall, otherMall]);
    const store = new ConversationStore();
    const model = scriptedModel(
      update({ edits: [
        { action: "set", field: "origin", selection: "gps" },
        { action: "set", field: "destination", query: "mall", selection: "ask" },
      ] }),
      getGps(),
      call("search_nearby_places", { field: "destination" }),
      call("ask_user", { field: "destination", question: "Which mall?" }),
      async ({ state }) => {
        expect(state.draft.origin?.selected).toBeNull();
        expect(state.draft.destination?.selected?.id).toBe(mall.id);
        return getGps();
      },
    );
    const service = new AiChatService(store, model);
    const first = await service.chat("s", "u", "Go to the mall", gps);
    const option = first.options!.find(choice => choice.label.includes("Harbour Mall"))!;
    const second = await service.chat("s", "u", "Harbour Mall", gps, {
      optionId: option.id, currentLocationCapturedAt: new Date(Date.now() - 6 * 60_000).toISOString(),
    });
    expect(second.locationRequest).toBeNull();
    expect(second.clarificationQuestion).toBe("Can I use your current location?");
  });

  it.each(["denied", "unavailable", "timeout"] as const)("asks for a starting address after GPS is %s", async locationStatus => {
    const model = scriptedModel(
      update({ edits: [
        { action: "set", field: "origin", selection: "gps" },
        { action: "set", field: "destination", query: "Halifax Airport" },
      ] }),
      getGps(),
      call("ask_user", { field: "origin", question: "Where should I start?" }),
    );
    const service = new AiChatService(new ConversationStore(), model);
    const first = await service.chat("s", "u", "Take me to the airport", null);
    expect(first.clarificationQuestion).toBe("Can I use your current location?");
    const consent = await service.chat("s", "u", "Yes", null);
    expect(consent.locationRequest).toEqual({ purpose: "origin" });
    const second = await service.chat("s", "u", "Yes", null, { continuePlanning: true, locationStatus });
    expect(second.locationRequest).toBeNull();
    expect(second.clarificationQuestion).toMatch(/start|origin/i);
  });

  it("retries a failed route using tool feedback and retains both verified endpoints", async () => {
    const gate = deferred<void>();
    const geocodes = vi.spyOn(geoapifyProvider, "forwardGeocode").mockImplementation(async query => {
      if (geocodes.mock.calls.length === 2) gate.resolve();
      await gate.promise;
      return [query === "Home" ? home : office];
    });
    const compute = vi.spyOn(routeService, "compute")
      .mockRejectedValueOnce(new RoutingProviderTimeoutError())
      .mockResolvedValue(route);
    const model = scriptedModel(
      update({ edits: [
        { action: "set", field: "origin", query: "Home" },
        { action: "set", field: "destination", query: "Office" },
      ] }),
      endpoints,
      async (_, previous) => {
        expect(previous.map(item => item.call.id)).toEqual(endpoints.calls.map(item => item.id));
        expect(previous.every(item => item.result.ok)).toBe(true);
        return call("compute_route");
      },
      async (_, previous) => {
        expect(previous[0]?.result).toMatchObject({ ok: false, retryable: true });
        return call("compute_route");
      },
      call("evaluate_constraints"),
      call("present_trip"),
    );
    const service = new AiChatService(new ConversationStore(), model);
    const response = await service.chat("s", "u", "Home to Office", gps);
    expect(response.proposal?.origin.id).toBe(home.id);
    expect(response.proposal?.destination.id).toBe(office.id);
    expect(geocodes).toHaveBeenCalledTimes(2);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("reuses verified stops after changing the destination and removes only the requested stop", async () => {
    const places = [home, office, cafe, airport];
    const geocodes = vi.spyOn(geoapifyProvider, "forwardGeocode").mockImplementation(async query =>
      places.filter(item => item.name === query),
    );
    const nearby = vi.spyOn(geoapifyProvider, "searchNearbyPlaces").mockImplementation(async query =>
      places.filter(item => item.name === query),
    );
    const compute = vi.spyOn(routeService, "compute").mockImplementation(async ({ waypoints }) => ({
      ...route,
      legs: Array.from({ length: waypoints.length + 1 }, () => route.legs[0]!),
    }));
    const model = scriptedModel(
      update({ edits: [
        { action: "set", field: "origin", query: "Home" },
        { action: "set", field: "destination", query: "Office" },
        { action: "add", field: "stop", query: "Corner Cafe", minutes: 15 },
      ] }),
      endpoints,
      async ({ state }) => geocode(state.draft.stops[0]!.id),
      ...finishRoute(),
      update({ edits: [{ action: "set", field: "destination", query: "Halifax Airport" }] }),
      geocode("destination"),
      ...finishRoute(),
      async ({ state }) => update({ edits: [{ action: "remove", field: state.draft.stops[0]!.id }] }),
      ...finishRoute(),
    );
    const service = new AiChatService(new ConversationStore(), model);
    const first = await service.chat("s", "u", "Home to Office via Corner Cafe for 15 minutes", null);
    expect(first.proposal?.waypoints).toMatchObject([{ id: cafe.id, estimatedStopDurationSeconds: 900 }]);
    const changed = await service.chat("s", "u", "Change the destination to Halifax Airport", null);
    expect(changed.proposal?.destination.id).toBe(airport.id);
    expect(changed.proposal?.waypoints).toEqual(first.proposal?.waypoints);
    expect(changed.proposal?.revision).toBeGreaterThan(first.proposal!.revision);
    const removed = await service.chat("s", "u", "Remove Corner Cafe", null);
    expect(removed.proposal?.waypoints).toEqual([]);
    expect(removed.proposal?.origin.id).toBe(home.id);
    expect(removed.proposal?.destination.id).toBe(airport.id);
    expect(geocodes).toHaveBeenCalledTimes(3);
    expect(nearby).toHaveBeenCalledTimes(1);
    // The first route with a waypoint also computes the direct baseline used
    // by the geographic suitability check.
    expect(compute).toHaveBeenCalledTimes(4);
  });
});
