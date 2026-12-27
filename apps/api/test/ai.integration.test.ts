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
import { geoapifyProvider } from "../src/places/geoapify.provider.js";
import { routeService } from "../src/routes/routes.service.js";
import { call, deferred, reply, scriptedModel, update } from "./ai.fixtures.js";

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
  const created = await agent.post("/api/conversations").set("Origin", appOrigin).expect(201);
  const id = created.body.conversation.conversationId as string;
  let revision = 0;
  return Object.assign(agent, {
    conversationId: id,
    chat(body: object, accept = "application/json") {
      return agent.post(`/api/conversations/${id}/messages`)
        .set("Origin", appOrigin).set("Accept", accept)
        .send({ expectedRevision: revision, requestId: randomUUID(), ...body })
        .then(response => {
          if (response.status === 200 && typeof response.body?.revision === "number") revision = response.body.revision;
          return response;
        });
    },
  });
}

async function chat(agent: Awaited<ReturnType<typeof authenticatedAgent>>, body: object, status = 200) {
  const response = await agent.chat(body);
  expect(response.status).toBe(status);
  return response;
}

beforeEach(() => {
  vi.spyOn(aiService, "next").mockResolvedValue(reply("How can I help?"));
});

describe("AI chat API integration", () => {
  it("frames a terminal response even when no progress was emitted", async () => {
    const agent = await authenticatedAgent("instant");
    const response = await agent.chat({ message: "Hello" }, "application/x-ndjson");
    expect(response.status).toBe(200);
    expect(response.text.endsWith("\n")).toBe(true);
    expect(JSON.parse(response.text)).toMatchObject({ status: 200, body: { message: expect.any(String) } });
  });

  it("persists turns and rejects stale revisions and repeated request IDs", async () => {
    const agent = await authenticatedAgent("persist");
    const requestId = randomUUID();
    const first = await chat(agent, { message: "Plan a weekend drive", requestId });
    expect(first.body).toMatchObject({
      revision: 1,
      conversation: { title: "Plan a weekend drive" },
      messages: [{ position: 1, role: "user" }, { position: 2, role: "assistant" }],
    });
    const stale = await chat(agent, { message: "Again", expectedRevision: 0 }, 409);
    expect(stale.body.code).toBe("conversation_conflict");
    const repeated = await chat(agent, { message: "Again", requestId }, 409);
    expect(repeated.body.code).toBe("conversation_conflict");
    expect(aiService.next).toHaveBeenCalledTimes(1);

    const path = `/api/conversations/${agent.conversationId}`;
    const detail = await agent.get(path).expect(200);
    expect(detail.body).toMatchObject({ revision: 1, status: "idle", hasEarlierMessages: false });
    expect(detail.body.messages).toHaveLength(2);
    const earlier = await agent.get(`${path}/messages?before=2`).expect(200);
    expect(earlier.body.messages).toMatchObject([{ position: 1, options: [] }]);
    const renamed = await agent.patch(path).set("Origin", appOrigin).send({ title: "  Weekend  " }).expect(200);
    expect(renamed.body.conversation).toMatchObject({ title: "Weekend", updatedAt: first.body.conversation.updatedAt });
    const list = await agent.get("/api/conversations?limit=1").expect(200);
    expect(list.body).toEqual({ conversations: [renamed.body.conversation], nextCursor: null });
    await agent.delete(path).set("Origin", appOrigin).expect(204);
    await agent.get(path).expect(404);
  });

  it("restores a stored proposal and recomputes it once its evidence expires", async () => {
    vi.spyOn(geoapifyProvider, "forwardGeocode").mockImplementation(async query => [{
      id: query, name: query, label: query, latitude: 44, longitude: query === "Home" ? -63 : -63.1,
      resultType: "amenity", timezone: "America/Halifax",
    }]);
    const compute = vi.spyOn(routeService, "compute").mockResolvedValue({
      geometry: { type: "MultiLineString", coordinates: [[[-63, 44], [-63.1, 44]]] },
      distanceMeters: 8_000.5, durationSeconds: 600.25,
      legs: [{ distanceMeters: 8_000.5, durationSeconds: 600.25, instructions: [] }],
    });
    const route = () => [call("compute_route"), call("evaluate_constraints"), call("present_trip")];
    vi.mocked(aiService.next).mockImplementation(scriptedModel(
      update({ edits: [{ action: "set", field: "origin", query: "Home" }, { action: "set", field: "destination", query: "Office" }] }),
      call("geocode_place", { field: "origin" }), call("geocode_place", { field: "destination" }),
      ...route(),
      call("present_trip"),
      async ({ state }) => {
        expect(state.route).toBeNull();
        expect(state.draft.destination?.selected?.id).toBe("Office");
        return call("compute_route");
      },
      ...route().slice(1),
    ));
    const agent = await authenticatedAgent("restore");
    const path = `/api/conversations/${agent.conversationId}`;
    const first = await chat(agent, { message: "Home to Office" });
    expect(first.body.conversation.title).toBe("Home to Office");
    const restored = await agent.get(path).expect(200);
    expect(restored.body).toMatchObject({ status: "proposed", proposalExpired: false, proposal: first.body.proposal });
    const again = await chat(agent, { message: "Show it again" });
    expect(again.body.proposal.proposalId).toBe(first.body.proposal.proposalId);

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60_000);
    const expired = await agent.get(path).expect(200);
    expect(expired.body).toMatchObject({ status: "idle", proposalExpired: true, proposal: null, revision: 2 });
    const refreshed = await chat(agent, { message: "Recalculate" });
    expect(refreshed.body.proposal.proposalId).not.toBe(first.body.proposal.proposalId);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("limits repeated chat requests by authenticated user", async () => {
    const agent = await authenticatedAgent("limited");
    for (let i = 0; i < 20; i++) {
      await chat(agent, { message: "Hello" });
    }
    await chat(agent, { message: "Hello" }, 429);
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
    const first = chat(agent, { message: "Hello" });
    await started.promise;
    await chat(agent, { message: "Hello" }, 429);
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
    const path = `/api/conversations/${randomUUID()}/messages`;
    const body = { message: "Hello", expectedRevision: 0, requestId: randomUUID() };
    await request(app).post(path).set("Origin", appOrigin).send(body).expect(401);
    const agent = await authenticatedAgent("origin");
    await agent.post(`/api/conversations/${agent.conversationId}/messages`).send(body).expect(403);
    await agent.post(path).set("Origin", appOrigin).send(body).expect(404);
    await agent.post("/api/ai/chat").set("Origin", appOrigin).send(body).expect(404);
    expect(aiService.next).not.toHaveBeenCalled();
  });

  it("asks for consent before requesting current location when origin is missing", async () => {
    vi.mocked(aiService.next)
      .mockResolvedValueOnce(update({
        edits: [
          { action: "set", field: "origin", selection: "gps" },
          { action: "set", field: "destination", query: "Signal Hill" },
        ],
      }))
      .mockResolvedValueOnce(call("get_current_location"));
    const agent = await authenticatedAgent();
    const response = await chat(agent, { message: "  Take me to Signal Hill  " });

    expect(vi.mocked(aiService.next).mock.calls[0]?.[0].message).toBe("Take me to Signal Hill");
    expect(response.body).toEqual(
      expect.objectContaining({
        message: expect.any(String),
        intent: "plan_trip",
        locationRequest: null,
        clarificationQuestion: "Can I use your current location?",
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
    await chat(agent, { message: "Stop at the pharmacy" });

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

    await chat(first, { message: "Airport" });
    await chat(second, { message: "Downtown" });
    await chat(first, { message: "Harbour" });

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

    await chat(owner, { message: "Show my trip" });
    await chat(other, { message: "Show my trips" });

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
    await chat(agent, body, status);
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
    const response = await chat(agent, { message: "Hello" }, status);

    expect(response.body).toEqual({ error: message });
    expect(response.text).not.toContain("secret");
  });
});
