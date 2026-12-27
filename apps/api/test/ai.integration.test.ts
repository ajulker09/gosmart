import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import {
  aiService,
  AiInvalidOutputError,
  AiServiceTimeoutError,
  getAiErrorDiagnostic,
} from "../src/ai/ai.service.js";
import type { ModelStep } from "../src/ai/agent-contracts.js";
import { call, deferred, reply, update } from "./ai.fixtures.js";

const appOrigin = "http://localhost:5173";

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
  vi.spyOn(aiService, "next").mockResolvedValue(reply("How can I help?"));
});

describe("AI chat API integration", () => {
  it("frames a terminal response even when no progress was emitted", async () => {
    const agent = await authenticatedAgent("instant");
    const response = await agent.post("/api/ai/chat")
      .set("Origin", appOrigin).set("Accept", "application/x-ndjson")
      .send({ message: "Hello" }).expect(200);
    expect(response.text.endsWith("\n")).toBe(true);
    expect(JSON.parse(response.text)).toMatchObject({ status: 200, body: { message: expect.any(String) } });
  });

  it("limits repeated chat requests by authenticated user", async () => {
    const agent = await authenticatedAgent("limited");
    for (let i = 0; i < 20; i++) {
      await agent.post("/api/ai/chat").set("Origin", appOrigin).send({ message: "Hello" }).expect(200);
    }
    await agent.post("/api/ai/chat").set("Origin", appOrigin).send({ message: "Hello" }).expect(429);
    expect(aiService.next).toHaveBeenCalledTimes(20);
  });

  it("rejects a duplicate while the first request is still running", async () => {
    const agent = await authenticatedAgent("overlap");
    const started = deferred<void>();
    const finish = deferred<ModelStep>();
    vi.mocked(aiService.next).mockImplementationOnce(async () => {
      started.resolve();
      return finish.promise;
    });
    const send = () => agent.post("/api/ai/chat").set("Origin", appOrigin).send({ message: "Hello" });
    const first = send().expect(200).then(response => response);
    await started.promise;
    await send().expect(429);
    finish.resolve(reply("Hello"));
    await first;
    expect(aiService.next).toHaveBeenCalledTimes(1);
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
    expect(aiService.next).not.toHaveBeenCalled();
  });

  it("returns structured intent and requests current location when origin is missing", async () => {
    vi.mocked(aiService.next)
      .mockResolvedValueOnce(update({
        edits: [
          { action: "set", field: "origin", selection: "gps" },
          { action: "set", field: "destination", query: "Signal Hill" },
        ],
      }))
      .mockResolvedValueOnce(call("get_current_location"));
    const agent = await authenticatedAgent();
    const response = await agent
      .post("/api/ai/chat")
      .set("Origin", appOrigin)
      .send({ message: "  Take me to Signal Hill  " })
      .expect(200);

    expect(vi.mocked(aiService.next).mock.calls[0]?.[0].message).toBe("Take me to Signal Hill");
    expect(response.body).toEqual(
      expect.objectContaining({
        message: expect.any(String),
        intent: "plan_trip",
        locationRequest: { purpose: "origin" },
        tripIntent: expect.objectContaining({
          destination: expect.objectContaining({ query: "Signal Hill" }),
        }),
      }),
    );
  });

  it("logs performance metrics without personal trip data", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.mocked(aiService.next)
      .mockResolvedValueOnce(update({
        edits: [
          { action: "set", field: "origin", query: "Home" },
          { action: "set", field: "destination", query: "Office" },
          { action: "add", field: "stop", query: "Pharmacy", minutes: 10 },
        ],
      }))
      .mockResolvedValueOnce(call("ask_user", { question: "Which pharmacy?" }));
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
    const destinations: (string | undefined)[] = [];
    vi.mocked(aiService.next).mockImplementation(async ({ state, message }, previous) => {
      if (previous.length) return reply("Updated");
      destinations.push(state.draft.destination?.query);
      return update({ edits: [{ action: "set", field: "destination", query: message }] });
    });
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

    expect(destinations).toEqual([undefined, undefined, "Airport"]);
  });

  it("limits native trip reads to the authenticated owner and disallows model writes", async () => {
    const owner = await authenticatedAgent("owner");
    const other = await authenticatedAgent("other");
    const trip = {
      confirmationKey: randomUUID(),
      totalDistanceMeters: 1_200,
      estimatedDurationSeconds: 120,
      stops: [
        { type: "ORIGIN", name: "Private address", latitude: 44, longitude: -63, estimatedDurationSeconds: 0 },
        { type: "DESTINATION", name: "Office", latitude: 45, longitude: -63, estimatedDurationSeconds: 0 },
      ],
    };
    const saved = await owner.post("/api/trips").set("Origin", appOrigin).send(trip).expect(201);
    const tripId = saved.body.trip.tripId as string;
    const model = vi.mocked(aiService.next);
    model
      .mockResolvedValueOnce(call("get_trip", { tripId }))
      .mockResolvedValueOnce(reply("Found a trip"))
      .mockResolvedValueOnce(call("get_trip", { tripId }))
      .mockResolvedValueOnce(call("list_trips", { limit: 5 }))
      .mockResolvedValueOnce(call("save_trip", { ...trip, confirmationKey: randomUUID() }))
      .mockResolvedValueOnce(reply("No trip found"));

    await owner.post("/api/ai/chat").set("Origin", appOrigin).send({ message: "Show my trip" }).expect(200);
    await other.post("/api/ai/chat").set("Origin", appOrigin).send({ message: "Show my trips" }).expect(200);

    const results = model.mock.calls.flatMap(([, previous]) => previous.map(({ result }) => result));
    expect(results.map(result => result.ok)).toEqual([true, false, true, false]);
    expect(JSON.stringify(results[0])).toContain("Private address");
    expect(JSON.stringify(results.slice(1))).not.toContain("Private address");
    const otherTrips = await other.get("/api/trips").expect(200);
    expect(otherTrips.body.trips).toEqual([]);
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
    expect(aiService.next).not.toHaveBeenCalled();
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
    vi.mocked(aiService.next).mockRejectedValue(error);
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
