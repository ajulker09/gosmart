import { describe, expect, it, vi } from "vitest";
import { RequestBudget, RequestDeadlineError, RequestCancelledError } from "../src/ai/budget.js";
import { AiChatService } from "../src/ai/ai-chat.service.js";
import { createEmptyConversationState } from "../src/ai/conversation.store.js";
import { MemoryConversationStore as ConversationStore } from "./conversation.fixture.js";
import type { ModelStep, Turn } from "../src/ai/agent-contracts.js";
import { GeoapifyRoutingProvider } from "../src/routes/geoapify-routing.provider.js";
import { aiService } from "../src/ai/ai.service.js";
import { deferred, reply, scriptedModel, update } from "./ai.fixtures.js";

function modelTurn(budget: RequestBudget): Turn {
  return {
    state: createEmptyConversationState(),
    message: "Plan a trip",
    userId: "user",
    budget,
    attempts: new Map(),
    intent: "plan_trip",
    locationRequest: false,
  };
}

describe("shared chat budget", () => {
  it("treats ten seconds as a target and emits distinct execution phases", () => {
    const budget = new RequestBudget();
    const progress = vi.fn();
    budget.onProgress = progress;
    const clock = vi.spyOn(performance, "now").mockReturnValue(budget.started + 11_000);
    try {
      expect(budget.remaining()).toBe(49_000);
      budget.progress("locations");
      budget.progress("locations");
      budget.progress("routes");
      expect(progress.mock.calls).toEqual([["locations"], ["routes"]]);
      expect(budget.firstProgressMs).toBe(11_000);
    } finally {
      clock.mockRestore();
      budget.close();
    }
  });

  it("does not retry a retryable HTTP status inside the SDK", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    vi.stubEnv("OPENAI_MODEL", "gpt-5.4-mini");
    const fetcher = vi.fn(async () => Response.json({ error: { message: "Busy" } }, { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const budget = new RequestBudget();
    try {
      await expect(aiService.next(modelTurn(budget), [])).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(budget.models).toHaveLength(1);
    } finally {
      budget.close();
      vi.unstubAllGlobals();
    }
  });

  it("preserves provider call IDs and sends failed function results back for correction", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-only");
    vi.stubEnv("OPENAI_MODEL", "gpt-5.4-mini");
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        object: "response", status: "completed",
        output: [{ type: "function_call", name: "update_trip", call_id: "call_1", arguments: "{broken" }],
      }))
      .mockResolvedValueOnce(Response.json({
        object: "response", status: "completed",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Where to?" }] }],
      }));
    vi.stubGlobal("fetch", fetcher);
    const budget = new RequestBudget();
    try {
      const turn = modelTurn(budget);
      const { calls } = await aiService.next(turn, []);
      expect(calls).toEqual([{ id: "call_1", name: "update_trip", args: null }]);
      const result = { ok: false as const, error: "Invalid trip update" };
      const second = await aiService.next(turn, [{ call: calls[0]!, result }]);
      expect(second.text).toBe("Where to?");
      const body = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
      expect(body.input.slice(-2)).toEqual([
        { type: "function_call", call_id: "call_1", name: "update_trip", arguments: "null" },
        { type: "function_call_output", call_id: "call_1", output: JSON.stringify(result) },
      ]);
      expect(body.tools.map((tool: { name: string }) => tool.name)).not.toContain("save_trip");
      expect(body.store).toBe(false);
    } finally {
      budget.close();
      vi.unstubAllGlobals();
    }
  });

  it("expires a blocked model and ignores its result after a later turn", async () => {
    const store = new ConversationStore();
    const budget = new RequestBudget(35);
    const delayed = deferred<ModelStep>();
    const model = scriptedModel(
      () => delayed.promise,
      update({ edits: [{ action: "set", field: "destination", query: "New trip" }] }),
      reply("Updated"),
    );
    const service = new AiChatService(store, model);
    const started = performance.now();
    await expect(service.chat("s", "u", "old", null, { budget })).rejects.toBeInstanceOf(RequestDeadlineError);
    expect(budget.signal.aborted).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
    await service.chat("s", "u", "new", null);
    delayed.resolve(update({ edits: [{ action: "set", field: "destination", query: "Old" }] }));
    await delayed.promise;
    expect(store.get("s").draft.destination?.query).toBe("New trip");
    expect(store.get("s").history).toHaveLength(2);
    expect(model).toHaveBeenCalledTimes(3);
  });

  it("cancels a chat awaiting the model without committing partial edits", async () => {
    const store = new ConversationStore();
    const budget = new RequestBudget();
    const started = deferred<void>();
    const delayed = deferred<ModelStep>();
    const model = scriptedModel(
      update({ edits: [{ action: "set", field: "origin", query: "Home" }] }),
      async () => {
        started.resolve();
        return delayed.promise;
      },
    );
    const service = new AiChatService(store, model);
    const pending = service.chat("s", "u", "Start at Home", null, { budget });
    await started.promise;
    budget.cancel();
    await expect(pending).rejects.toBeInstanceOf(RequestCancelledError);
    delayed.resolve(reply("Finished"));
    expect(store.get("s")).toEqual(createEmptyConversationState());
    budget.close();
  });

  it("rejects work below the minimum remaining time and cancels an outstanding provider fetch", async () => {
    const short = new RequestBudget(100);
    expect(() => short.remaining(200)).toThrow(RequestDeadlineError);
    short.close();
    const budget = new RequestBudget();
    const fetcher: typeof fetch = async (_, options) => new Promise((_, reject) => {
      options?.signal?.addEventListener("abort", () => reject(options.signal?.reason));
    });
    const provider = new GeoapifyRoutingProvider(() => "fixture", fetcher);
    const pending = provider.computeRoute([], budget.signal);
    budget.cancel();
    await expect(pending).rejects.toThrow();
    expect(budget.signal.reason).toBeInstanceOf(RequestCancelledError);
    budget.close();
  });
});
