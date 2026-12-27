import { describe, expect, it, vi } from "vitest";
import { RequestBudget, RequestDeadlineError, RequestCancelledError } from "../src/ai/budget.js";
import { AiChatService } from "../src/ai/ai-chat.service.js";
import { ConversationStore } from "../src/ai/conversation.store.js";
import { AgentOrchestrator } from "../src/ai/agent-orchestrator.js";
import { createEmptyTripIntent } from "../src/ai/ai.schemas.js";
import { toolRegistry } from "../src/ai/tool-registry.js";
import { GeoapifyRoutingProvider } from "../src/routes/geoapify-routing.provider.js";
import { aiService } from "../src/ai/ai.service.js";
import { conventionalPlan, deferred, extractedIntent, modelResult } from "./ai.fixtures.js";

const hard = (text: string) => ({ text, strength: "hard" as const });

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
      await expect(aiService.extractIntent({
        message: "Plan a trip", history: [], currentTripIntent: createEmptyTripIntent(), budget,
      })).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(budget.models).toHaveLength(1);
    } finally {
      budget.close();
      vi.unstubAllGlobals();
    }
  });
  it("expires a blocked extraction and prevents a late result from replacing a later turn", async () => {
    const store = new ConversationStore();
    const budget = new RequestBudget(35);
    const delayed = deferred<ReturnType<typeof modelResult>>();
    const extract = vi.fn().mockReturnValueOnce(delayed.promise).mockResolvedValue(modelResult(extractedIntent({
      destinationChange: { operation: "set", location: hard("New trip") },
    })));
    const service = new AiChatService(store, extract);
    const started = performance.now();
    await expect(service.chat("s", "u", "old", null, { budget })).rejects.toBeInstanceOf(RequestDeadlineError);
    expect(budget.signal.aborted).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
    delayed.resolve(modelResult(extractedIntent({ destinationChange: { operation: "set", location: hard("Old") } })));
    await service.chat("s", "u", "new", null);
    expect(store.get("s").tripIntent.destination?.text).toBe("New trip");
    expect(store.get("s").history).toHaveLength(2);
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

  it("runs independent geocodes concurrently, waits for both, and reuses the route on retry", async () => {
    const intent = createEmptyTripIntent();
    intent.origin = hard("Home");
    intent.destination = hard("Office");
    const extraction = extractedIntent({
      originChange: { operation: "set", location: intent.origin },
      destinationChange: { operation: "set", location: intent.destination },
    });
    const plan = conventionalPlan(intent, extraction);
    const gate = deferred<void>();
    let calls = 0;
    const execute = vi.spyOn(toolRegistry, "execute").mockImplementation(async (name, args) => {
      if (name === "geocode_place") {
        calls++;
        if (calls === 2) gate.resolve();
        await gate.promise;
        const query = (args as { query: string }).query;
        return { success: true, data: { candidates: [{
          id: query, name: query, label: query, latitude: 45, longitude: -75, resultType: "building",
        }] } };
      }
      expect(calls).toBe(2);
      return { success: true, data: {
        geometry: { type: "MultiLineString", coordinates: [[[-75, 45], [-75, 46]]] },
        distanceMeters: 1200, durationSeconds: 120, legs: [],
      } };
    });
    const store = new ConversationStore();
    const agent = new AgentOrchestrator();
    const service = new AiChatService(store, async () => ({ ...modelResult(extraction), plan }), r => agent.run(r));
    const first = await service.chat("s", "u", "first", null);
    expect(first.proposal).toBeTruthy();
    const second = await service.chat("s", "u", "again", null);
    expect(second.orchestration?.traces[0]?.reused).toBe(true);
    expect(execute).toHaveBeenCalledTimes(3);
    const changed = extractedIntent({
      preferenceChanges: [{ category: "maximum_duration", operation: "set", value: "2 hours", strength: "hard", target: null }],
    });
    const revised = new AiChatService(store, async () => ({ ...modelResult(changed), plan }), r => agent.run(r));
    const next = await revised.chat("s", "u", "Within two hours", null);
    expect(next.orchestration?.traces[0]?.reused).toBe(false);
    expect(next.proposal?.feasibility).toBe("feasible");
  });
});
