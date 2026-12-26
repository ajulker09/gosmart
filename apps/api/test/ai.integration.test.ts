import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import {
  aiService,
  AiInvalidOutputError,
  AiServiceTimeoutError,
  getAiErrorDiagnostic,
} from "../src/ai/ai.service.js";
import { deferred, extractedIntent, modelResult } from "./ai.fixtures.js";
import { agentOrchestrator } from "../src/ai/agent-orchestrator.js";

const appOrigin = "http://localhost:5173";
const hardLocation = (text: string) => ({ text, strength: "hard" as const });

async function authenticatedAgent(label = "default") {
  const agent = request.agent(app);
  await agent
    .post("/api/auth/register")
    .set("Origin", appOrigin)
    .send({
      name: `AI Chat ${label}`,
      email: `ai-chat-${label}@example.com`,
      password: "correct-horse-battery-staple",
    })
    .expect(201);
  return agent;
}

beforeEach(() => {
  vi.spyOn(agentOrchestrator, "run").mockResolvedValue({
    proposal: null,
    clarificationQuestion: null,
    explanation: "No proposal generated in this test.",
    plan: [], traces: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    locationRequest: null,
    locations: [],
    pendingClarification: null,
    currentLocation: null,
    currentLocationStatus: "unknown",
    currentLocationCapturedAt: null,
    toolCache: [],
    lastClarificationKey: null,
    assumptions: [],
    llmPlan: null,
    replanAttempts: 0,
    constraintDiagnostics: null,
    planFailures: [],
  });
  vi.spyOn(aiService, "extractIntent").mockResolvedValue(
    modelResult(extractedIntent({
      intent: "general_conversation",
      assistantMessage: "I hear you—you would like help planning a trip.",
    })),
  );
});

describe("AI chat API integration", () => {
  it("limits repeated chat requests by authenticated user", async () => {
    const agent = await authenticatedAgent("limited");
    for (let i = 0; i < 20; i++) {
      await agent.post("/api/ai/chat").set("Origin", appOrigin).send({ message: "Hello" }).expect(200);
    }
    await agent.post("/api/ai/chat").set("Origin", appOrigin).send({ message: "Hello" }).expect(429);
    expect(aiService.extractIntent).toHaveBeenCalledTimes(20);
  });

  it("rejects a duplicate while the first request is still running", async () => {
    const agent = await authenticatedAgent("overlap");
    const started = deferred<void>();
    const finish = deferred<ReturnType<typeof modelResult>>();
    vi.mocked(aiService.extractIntent).mockImplementationOnce(async () => {
      started.resolve();
      return finish.promise;
    });
    const send = () => agent.post("/api/ai/chat").set("Origin", appOrigin).send({ message: "Hello" });
    const first = send().expect(200).then(response => response);
    await started.promise;
    await send().expect(429);
    finish.resolve(modelResult(extractedIntent({ intent: "general_conversation" })));
    await first;
    expect(aiService.extractIntent).toHaveBeenCalledTimes(1);
  });
  it("sanitizes development diagnostics without hiding provider metadata", () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test-secret-value");
    const providerError = Object.assign(
      new Error("Invalid key sk-test-secret-value"),
      { status: 401, code: "invalid_api_key" },
    );

    expect(getAiErrorDiagnostic(providerError)).toEqual({
      type: "Error",
      providerStatus: 401,
      code: "invalid_api_key",
      message: "Invalid key [REDACTED]",
    });
  });

  it("requires a trusted authenticated request", async () => {
    await request(app).post("/api/ai/chat").send({ message: "Hello" }).expect(403);
    await request(app)
      .post("/api/ai/chat")
      .set("Origin", appOrigin)
      .send({ message: "Hello" })
      .expect(401);
    expect(aiService.extractIntent).not.toHaveBeenCalled();
  });

  it("returns structured intent and requests current location when origin is missing", async () => {
    vi.mocked(aiService.extractIntent).mockResolvedValue(
      modelResult(extractedIntent({
        destinationChange: {
          operation: "set",
          location: hardLocation("Signal Hill"),
        },
      })),
    );
    vi.mocked(agentOrchestrator.run).mockResolvedValue({
      proposal: null,
      clarificationQuestion: null,
      explanation: "I need your current location to start from where you are.",
      plan: [], traces: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      locationRequest: { purpose: "origin" },
      locations: [],
      pendingClarification: {
        kind: "current_location",
        field: "origin",
        question: "I need your current location to start from where you are.",
        askedCount: 1,
        key: "current_location:origin",
      },
      currentLocation: null,
      currentLocationStatus: "requested",
      currentLocationCapturedAt: null,
      toolCache: [],
      lastClarificationKey: "current_location:origin",
      assumptions: [],
      llmPlan: null,
      replanAttempts: 0,
      constraintDiagnostics: null,
      planFailures: [],
    });
    const agent = await authenticatedAgent();
    const response = await agent
      .post("/api/ai/chat")
      .set("Origin", appOrigin)
      .send({ message: "  Take me to Signal Hill  " })
      .expect(200);

    expect(aiService.extractIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Take me to Signal Hill",
        history: [],
        currentTripIntent: expect.objectContaining({ origin: null, destination: null }),
      }),
    );
    expect(response.body).toEqual(
      expect.objectContaining({
        message: "I need your current location to start from where you are.",
        intent: "plan_trip",
        locationRequest: { purpose: "origin" },
        tripIntent: expect.objectContaining({
          destination: hardLocation("Signal Hill"),
        }),
      }),
    );
  });

  it("logs performance metrics without personal trip data", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.mocked(aiService.extractIntent).mockResolvedValue(
      modelResult(extractedIntent({
        originChange: { operation: "set", location: hardLocation("Home") },
        destinationChange: { operation: "set", location: hardLocation("Office") },
        waypointChanges: [
          {
            operation: "add",
            matchText: null,
            position: 1,
            waypoint: {
              location: hardLocation("Pharmacy"),
              stopDurationMinutes: 10,
            },
          },
        ],
      })),
    );
    const agent = await authenticatedAgent("logging");
    await agent
      .post("/api/ai/chat")
      .set("Origin", appOrigin)
      .send({ message: "Stop at the pharmacy" })
      .expect(200);

    const output = log.mock.calls.flat().join("\n");
    expect(output).toContain('"promptVersion"');
    expect(output).toContain('"latencyMs"');
    expect(output).not.toMatch(/Home|Office|Pharmacy|Stop at the pharmacy/);
    expect(output).toContain('"tokenUsage"');
    expect(output).not.toContain("[Object]");
  });

  it("keeps conversation context isolated between authenticated sessions", async () => {
    vi.mocked(aiService.extractIntent).mockImplementation(async ({ message }) =>
      modelResult(extractedIntent({
        destinationChange: {
          operation: "set",
          location: hardLocation(message),
        },
      })),
    );
    const first = await authenticatedAgent("first");
    const second = await authenticatedAgent("second");

    await first
      .post("/api/ai/chat")
      .set("Origin", appOrigin)
      .send({ message: "Airport" })
      .expect(200);
    await second
      .post("/api/ai/chat")
      .set("Origin", appOrigin)
      .send({ message: "Downtown" })
      .expect(200);
    await first
      .post("/api/ai/chat")
      .set("Origin", appOrigin)
      .send({ message: "Harbour" })
      .expect(200);

    const calls = vi.mocked(aiService.extractIntent).mock.calls;
    expect(calls[1]?.[0].currentTripIntent.destination).toBeNull();
    expect(calls[2]?.[0].currentTripIntent.destination?.text).toBe("Airport");
    expect(calls[2]?.[0].history).toHaveLength(2);
  });

  it.each([
    [{}, 400],
    [{ message: "   " }, 400],
    [{ message: "x".repeat(2_001) }, 400],
    [{ message: 42 }, 400],
  ])("rejects an invalid message", async (body, status) => {
    const agent = await authenticatedAgent("invalid");
    await agent
      .post("/api/ai/chat")
      .set("Origin", appOrigin)
      .send(body)
      .expect(status);
    expect(aiService.extractIntent).not.toHaveBeenCalled();
  });

  it.each([
    [
      new AiInvalidOutputError("invalid output"),
      502,
      "AI returned an invalid response. Please try again.",
    ],
    [
      new AiServiceTimeoutError("credential detail"),
      504,
      "AI response timed out. Please try again.",
    ],
    [
      new Error("api-key=secret"),
      503,
      "AI chat is temporarily unavailable. Please try again.",
    ],
  ])("returns safe AI service failures", async (error, status, message) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(aiService.extractIntent).mockRejectedValue(error);
    const agent = await authenticatedAgent(`failure-${status}`);
    const response = await agent
      .post("/api/ai/chat")
      .set("Origin", appOrigin)
      .send({ message: "Hello" })
      .expect(status);

    expect(response.body).toEqual({ error: message });
    expect(response.text).not.toContain("secret");
  });
});
