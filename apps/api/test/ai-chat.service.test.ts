import { describe, expect, it } from "vitest";
import { AiChatService } from "../src/ai/ai-chat.service.js";
import { ConversationStore } from "../src/ai/conversation.store.js";
import {
  AiInvalidOutputError,
  requireIntentExtraction,
  type IntentExtractionRequest,
  type IntentExtractionResult,
} from "../src/ai/ai.service.js";
import { extractedIntent, modelResult } from "./ai.fixtures.js";
import { createEmptyConversationState } from "../src/ai/conversation.store.js";

const hardLocation = (text: string) => ({ text, strength: "hard" as const });

function scriptedChatService(results: IntentExtractionResult[]) {
  const store = new ConversationStore();
  const requests: IntentExtractionRequest[] = [];
  const service = new AiChatService(store, async (request) => {
    requests.push(structuredClone({ ...request, budget: undefined }));
    const result = results.shift();
    if (!result) throw new Error("No scripted extraction result");
    return result;
  });
  return { requests, service, store };
}

describe("AI conversation service", () => {
  it("passes bounded history and current trip state into incremental turns", async () => {
    const { requests, service, store } = scriptedChatService([
      modelResult(extractedIntent({
        destinationChange: {
          operation: "set",
          location: hardLocation("Signal Hill"),
        },
      })),
      modelResult(extractedIntent({
        intent: "modify_trip",
        originChange: {
          operation: "set",
          location: hardLocation("Memorial University"),
        },
        waypointChanges: [
          {
            operation: "add",
            matchText: null,
            position: null,
            waypoint: { location: hardLocation("The Rooms"), stopDurationMinutes: 45 },
          },
          {
            operation: "add",
            matchText: null,
            position: null,
            waypoint: { location: hardLocation("Quidi Vidi"), stopDurationMinutes: null },
          },
        ],
      })),
    ]);

    const first = await service.chat("session-a", "user-a", "Take me to Signal Hill", null);
    expect(first.locationRequest).toEqual({ purpose: "origin" });
    expect(first.message).toBe("I need your current location to start from where you are.");

    const second = await service.chat(
      "session-a", "user-a",
      "Start at Memorial and stop at The Rooms for 45 minutes, then Quidi Vidi", null,
    );
    expect(requests[1]?.currentTripIntent.destination).toEqual(hardLocation("Signal Hill"));
    expect(requests[1]?.history).toEqual([
      { role: "user", content: "Take me to Signal Hill" },
      { role: "assistant", content: "I need your current location to start from where you are." },
    ]);
    expect(second.tripIntent.waypoints.map(({ location }) => location.text)).toEqual([
      "The Rooms",
      "Quidi Vidi",
    ]);
    expect(store.get("session-a").history).toHaveLength(4);
  });

  it("isolates state between authentication sessions", async () => {
    const store = new ConversationStore();
    const seen: IntentExtractionRequest[] = [];
    const service = new AiChatService(store, async (request) => {
      seen.push(structuredClone({ ...request, budget: undefined }));
      return modelResult(extractedIntent({
        destinationChange: {
          operation: "set",
          location: hardLocation(request.message),
        },
      }));
    });

    await service.chat("session-a", "user-a", "Airport", null);
    await service.chat("session-b", "user-b", "Downtown", null);

    expect(seen[0]?.currentTripIntent.destination).toBeNull();
    expect(seen[1]?.currentTripIntent.destination).toBeNull();
    expect(store.get("session-a").tripIntent.destination?.text).toBe("Airport");
    expect(store.get("session-b").tripIntent.destination?.text).toBe("Downtown");
  });

  it("clears prior context only when the user explicitly starts a new trip", async () => {
    const { service, store } = scriptedChatService([
      modelResult(extractedIntent({
        originChange: { operation: "set", location: hardLocation("Home") },
        destinationChange: { operation: "set", location: hardLocation("Work") },
      })),
      modelResult(extractedIntent({
        startsNewTrip: true,
        destinationChange: { operation: "set", location: hardLocation("Airport") },
      })),
    ]);

    await service.chat("session-a", "user-a", "Plan from Home to Work", null);
    await service.chat("session-a", "user-a", "Start a completely new trip to the Airport", null);

    const state = store.get("session-a");
    expect(state.tripIntent.origin).toBeNull();
    expect(state.tripIntent.destination?.text).toBe("Airport");
    expect(state.history).toHaveLength(2);
    expect(state.history[0]?.content).toContain("completely new trip");
  });

  it("bounds retained history to the six most recent turns", async () => {
    const store = new ConversationStore();
    const service = new AiChatService(
      store,
      async () => modelResult(extractedIntent({ intent: "general_conversation" })),
    );

    for (let turn = 1; turn <= 8; turn += 1) {
      await service.chat("session-a", "user-a", `Message ${turn}`, null);
    }

    const history = store.get("session-a").history;
    expect(history).toHaveLength(12);
    expect(history[0]?.content).toBe("Message 3");
    expect(history.at(-2)?.content).toBe("Message 8");
  });

  it("does not mutate conversation state when the model request fails", async () => {
    const store = new ConversationStore();
    const service = new AiChatService(store, async () => {
      throw new Error("provider unavailable");
    });

    await expect(service.chat("session-a", "user-a", "Plan a trip", null)).rejects.toThrow(
      "provider unavailable",
    );
    expect(store.get("session-a")).toEqual(createEmptyConversationState());
  });

  it("rejects invalid model output at the schema boundary", () => {
    expect(() => requireIntentExtraction({ intent: "plan_trip" })).toThrow(
      AiInvalidOutputError,
    );
  });
});
