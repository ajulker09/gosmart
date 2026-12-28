import { describe, expect, it, vi } from "vitest";
import { AiChatService } from "../src/ai/ai-chat.service.js";
import { geoapifyProvider } from "../src/places/geoapify.provider.js";
import { routeService } from "../src/routes/routes.service.js";
import { MemoryConversationStore as ConversationStore } from "./conversation.fixture.js";
import { call, reply, scriptedModel, update } from "./ai.fixtures.js";

describe("AI conversation service", () => {
  it("passes the previous turn's history and draft into a modification", async () => {
    const store = new ConversationStore();
    const model = scriptedModel(
      update({ edits: [{ action: "set", field: "destination", query: "Signal Hill" }] }),
      call("ask_user", { field: "origin", question: "Where should I start?" }),
      async ({ state }) => {
        expect(state.history).toEqual([
          { role: "user", content: "Take me to Signal Hill" },
          { role: "assistant", content: "Can I use your current location?" },
        ]);
        expect(state.draft.destination?.query).toBe("Signal Hill");
        return update({ edits: [
          { action: "set", field: "origin", query: "Memorial University" },
          { action: "add", field: "stop", query: "The Rooms", minutes: 45 },
          { action: "add", field: "stop", query: "Quidi Vidi" },
        ] });
      },
      reply("Updated the stops"),
    );
    const service = new AiChatService(store, model);
    await service.chat("session-a", "user-a", "Take me to Signal Hill", null);
    await service.chat("session-a", "user-a", "From Memorial via The Rooms for 45 minutes, then Quidi Vidi", null);

    const { draft, history } = store.get("session-a");
    expect(draft.origin?.query).toBe("Memorial University");
    expect(draft.destination?.query).toBe("Signal Hill");
    expect(draft.stops).toMatchObject([{ query: "The Rooms", minutes: 45 }, { query: "Quidi Vidi" }]);
    expect(history).toHaveLength(4);
  });

  it("preserves a draft through conversation and resets it on an explicit new trip", async () => {
    const store = new ConversationStore();
    const service = new AiChatService(store, scriptedModel(
      update({ edits: [
        { action: "set", field: "origin", query: "Home" },
        { action: "set", field: "destination", query: "Work" },
      ] }),
      reply("Added the trip"),
      reply("You're welcome"),
      update({ newTrip: true, edits: [{ action: "set", field: "destination", query: "Airport" }] }),
      reply("Started a new trip"),
    ));

    await service.chat("s", "u", "From Home to Work", null);
    const first = store.get("s").draft;
    await service.chat("s", "u", "Thanks", null);
    expect(store.get("s").draft).toEqual(first);
    await service.chat("s", "u", "Start a new trip to the airport", null);
    expect(store.get("s").draft).toMatchObject({ origin: null, destination: { query: "Airport" } });
  });

  it("bounds retained history to the six most recent turns", async () => {
    const store = new ConversationStore();
    const service = new AiChatService(store, async () => reply("Hello"));
    for (let turn = 1; turn <= 8; turn += 1) {
      await service.chat("session-a", "user-a", `Message ${turn}`, null);
    }

    const history = store.get("session-a").history;
    expect(history).toHaveLength(12);
    expect(history[0]?.content).toBe("Message 3");
    expect(history.at(-2)?.content).toBe("Message 8");
  });

  it("discards a partial edit when the model fails and permits a clean retry", async () => {
    const store = new ConversationStore();
    const model = scriptedModel(
      update({ edits: [{ action: "set", field: "destination", query: "Airport" }] }),
      async () => { throw new Error("provider unavailable"); },
      reply("Hello"),
    );
    const service = new AiChatService(store, model);
    const initial = store.get("s");
    await expect(service.chat("s", "u", "Plan a trip", null)).rejects.toThrow("provider unavailable");
    expect(store.get("s")).toEqual(initial);
    await service.chat("s", "u", "Hello", null);
    expect(store.get("s").history).toHaveLength(2);
  });

  it("rejects invented coordinates and premature proposals, then accepts a corrected edit", async () => {
    const store = new ConversationStore();
    const model = scriptedModel(
      call("update_trip", { edits: [{ action: "set", field: "origin", query: "Home", latitude: 45 }] }),
      call("present_trip"),
      update({ edits: [{ action: "set", field: "destination", query: "Office" }] }),
      call("ask_user", { field: "origin", question: "Where should I start?" }),
    );
    const service = new AiChatService(store, model);
    const response = await service.chat("s", "u", "Take me to Office", null);
    const results = model.mock.calls.flatMap(([, previous]) => previous.map(item => item.result.ok));
    expect(results).toEqual([false, false, true]);
    expect(response.proposal).toBeNull();
    expect(store.get("s").draft).toMatchObject({ origin: null, destination: { query: "Office" } });
  });

  it("bounds repeated unsuccessful tool calls", async () => {
    const store = new ConversationStore();
    const model = vi.fn(async () => call("compute_route"));
    const service = new AiChatService(store, model);
    const response = await service.chat("s", "u", "Plan a trip", null);
    expect(response.proposal).toBeNull();
    expect(model.mock.calls.length).toBeLessThanOrEqual(10);
  });

  it("reuses fresh authorized GPS without asking again", async () => {
    const store = new ConversationStore();
    const gps = {
      id: "gps:47.56,-52.71", label: "Current location", latitude: 47.56, longitude: -52.71,
      resultType: "gps",
    };
    vi.spyOn(geoapifyProvider, "forwardGeocode").mockResolvedValue([{
      id: "museum", label: "The Rooms", latitude: 47.565, longitude: -52.71,
      resultType: "amenity", timezone: "America/St_Johns",
    }]);
    vi.spyOn(routeService, "compute").mockResolvedValue({
      geometry: { type: "MultiLineString", coordinates: [[[-52.71, 47.56], [-52.71, 47.565]]] },
      distanceMeters: 800, durationSeconds: 120,
      legs: [{ distanceMeters: 800, durationSeconds: 120, instructions: [] }],
    });
    const service = new AiChatService(store, scriptedModel(
      update({ edits: [
        { action: "set", field: "origin", selection: "gps" },
        { action: "set", field: "destination", query: "The Rooms" },
      ] }),
      call("get_current_location"),
      reply("Using your current location."),
    ));

    const response = await service.chat("gps", "u", "Take me to The Rooms", gps, {
      locationStatus: "resolved", currentLocationCapturedAt: new Date().toISOString(),
    });
    expect(response.locationRequest).toBeNull();
    expect(response.clarificationQuestion).toBeNull();
    expect(response.proposal?.origin).toMatchObject(gps);
    expect(store.get("gps").draft.origin?.selected).toMatchObject({
      latitude: gps.latitude, longitude: gps.longitude, resultType: "gps",
    });
  });
});
