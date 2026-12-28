import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { ConversationDetail, ConversationListResponse, ConversationMessagesResponse, ConversationTurnResponse } from "@gosmart/shared";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import type { ModelStep } from "../src/ai/agent-contracts.js";
import { AiChatService } from "../src/ai/ai-chat.service.js";
import { aiService, AiInvalidOutputError } from "../src/ai/ai.service.js";
import { RequestBudget, RequestCancelledError } from "../src/ai/budget.js";
import {
  ConversationConflictError, createEmptyConversationState, MAX_HISTORY_MESSAGES, PrismaConversationStore,
  type ConversationState,
} from "../src/ai/conversation.store.js";
import { getPrismaClient } from "../src/database.js";
import { geoapifyProvider } from "../src/places/geoapify.provider.js";
import { routeService } from "../src/routes/routes.service.js";
import { call, deferred, reply, scriptedModel, update } from "./ai.fixtures.js";

const appOrigin = "http://localhost:5173";
const realNext = aiService.next;
const store = new PrismaConversationStore();

async function signIn(label: string) {
  const agent = request.agent(app);
  const email = `persistence-${label}@example.com`;
  const registered = await agent.post("/api/auth/register").set("Origin", appOrigin)
    .send({ name: `Persistence ${label}`, email, password: "correct-horse-battery-staple" }).expect(201);
  const { userId } = await getPrismaClient().user.findUniqueOrThrow({ where: { email } });
  const cookies = registered.headers["set-cookie"] as unknown as string[];
  const cookie = cookies.map(value => value.split(";")[0]).join("; ");
  return { agent, userId, cookie };
}

type Session = Awaited<ReturnType<typeof signIn>>;

async function createConversation({ agent }: Session): Promise<string> {
  const created = await agent.post("/api/conversations").set("Origin", appOrigin).expect(201);
  return (created.body as ConversationDetail).conversation.conversationId;
}

async function detail({ agent }: Session, id: string): Promise<ConversationDetail> {
  return (await agent.get(`/api/conversations/${id}`).expect(200)).body as ConversationDetail;
}

function send({ agent }: Session, id: string, message: string, expectedRevision: number, requestId: string = randomUUID()) {
  return agent.post(`/api/conversations/${id}/messages`).set("Origin", appOrigin)
    .send({ message, expectedRevision, requestId });
}

async function turn(session: Session, id: string, message: string): Promise<ConversationTurnResponse> {
  const { revision } = await store.load(session.userId, id);
  return (await send(session, id, message, revision).expect(200)).body as ConversationTurnResponse;
}

function snapshot(conversationId: string) {
  return getPrismaClient().conversation.findUniqueOrThrow({
    where: { conversationId },
    include: { state: true, messages: { orderBy: { position: "asc" } } },
  });
}

function pair(text: string) {
  return [{ role: "user" as const, content: text }, { role: "assistant" as const, content: `Reply to ${text}` }];
}

function draftState(destination: string): ConversationState {
  const state = createEmptyConversationState();
  state.draft.destination = { id: "destination", query: destination, selection: "named", minutes: null, candidates: [], selected: null };
  return state;
}

function mockRouting() {
  vi.spyOn(geoapifyProvider, "forwardGeocode").mockImplementation(async query => [{
    id: query, name: query, label: query, latitude: 47.5, longitude: query === "Home" ? -52.7 : -52.8,
    resultType: "amenity", timezone: "America/St_Johns",
  }]);
  vi.spyOn(routeService, "compute").mockResolvedValue({
    geometry: { type: "MultiLineString", coordinates: [[[-52.7, 47.5], [-52.8, 47.5]]] },
    distanceMeters: 8_000, durationSeconds: 600,
    legs: [{ distanceMeters: 8_000, durationSeconds: 600, instructions: [] }],
  });
}

async function proposeTrip(session: Session, id: string) {
  mockRouting();
  vi.mocked(aiService.next).mockImplementation(scriptedModel(
    update({ edits: [{ action: "set", field: "origin", query: "Home" }, { action: "set", field: "destination", query: "Office" }] }),
    call("geocode_place", { field: "origin" }), call("geocode_place", { field: "destination" }),
    call("compute_route"), call("evaluate_constraints"), call("present_trip"),
  ));
  const result = await turn(session, id, "Drive from Home to Office");
  expect(result.proposal).not.toBeNull();
  return result.proposal!;
}

beforeEach(() => {
  vi.spyOn(aiService, "next").mockResolvedValue(reply("How can I help?"));
});

describe("conversation persistence", () => {
  it("rejects unauthenticated access on every route", async () => {
    const path = `/api/conversations/${randomUUID()}`;
    const proposal = `${path}/proposals/${randomUUID()}`;
    const anonymous = request(app);
    const responses = await Promise.all([
      anonymous.get("/api/conversations"),
      anonymous.post("/api/conversations").set("Origin", appOrigin),
      anonymous.get(path),
      anonymous.get(`${path}/messages?before=2`),
      anonymous.patch(path).set("Origin", appOrigin).send({ title: "Mine" }),
      anonymous.delete(path).set("Origin", appOrigin),
      anonymous.post(`${path}/messages`).set("Origin", appOrigin)
        .send({ message: "Hello", expectedRevision: 0, requestId: randomUUID() }),
      anonymous.post(`${proposal}/confirm`).set("Origin", appOrigin).send({ revision: 1 }),
      anonymous.post(`${proposal}/reject`).set("Origin", appOrigin).send({ revision: 1 }),
    ]);
    expect(responses.map(response => response.status)).toEqual(responses.map(() => 401));
    expect(aiService.next).not.toHaveBeenCalled();
    expect(await getPrismaClient().conversation.count()).toBe(0);
  });

  it("hides another user's conversation and leaves the owner's data unchanged", async () => {
    const owner = await signIn("owner");
    const other = await signIn("other");
    const id = await createConversation(owner);
    const proposal = await proposeTrip(owner, id);
    const before = await snapshot(id);
    vi.mocked(aiService.next).mockClear();

    const path = `/api/conversations/${id}`;
    const proposalPath = `${path}/proposals/${proposal.proposalId}`;
    const { agent } = other;
    const attempts = [
      await agent.get(path),
      await agent.get(`${path}/messages?before=2`),
      await agent.patch(path).set("Origin", appOrigin).send({ title: "Taken" }),
      await agent.delete(path).set("Origin", appOrigin),
      await send(other, id, "Hello", before.state!.revision),
      await agent.post(`${proposalPath}/confirm`).set("Origin", appOrigin).send({ revision: proposal.revision }),
      await agent.post(`${proposalPath}/reject`).set("Origin", appOrigin).send({ revision: proposal.revision }),
    ];
    for (const response of attempts) {
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "Conversation not found" });
    }
    expect(aiService.next).not.toHaveBeenCalled();
    expect((await agent.get("/api/conversations").expect(200)).body).toEqual({ conversations: [], nextCursor: null });
    await expect(store.commit(other.userId, id, before.state!.revision, createEmptyConversationState(), { messages: pair("x") }))
      .rejects.toThrow();
    expect(await snapshot(id)).toEqual(before);
    expect(await getPrismaClient().trip.count()).toBe(0);
    expect((await detail(owner, id)).proposal).toEqual(proposal);
  });

  it("returns 400 for malformed identifiers", async () => {
    const session = await signIn("malformed");
    const { agent } = session;
    const id = await createConversation(session);
    const path = "/api/conversations/not-a-uuid";
    const proposalId = randomUUID();
    const attempts = [
      await agent.get(path),
      await agent.get(`${path}/messages?before=2`),
      await agent.patch(path).set("Origin", appOrigin).send({ title: "Title" }),
      await agent.delete(path).set("Origin", appOrigin),
      await send(session, "not-a-uuid", "Hello", 0),
      await send(session, id, "Hello", 0, "not-a-request-id"),
      await agent.post(`${path}/proposals/${proposalId}/confirm`).set("Origin", appOrigin).send({ revision: 1 }),
      await agent.post(`${path}/proposals/${proposalId}/reject`).set("Origin", appOrigin).send({ revision: 1 }),
      await agent.post(`/api/conversations/${id}/proposals/bad/confirm`).set("Origin", appOrigin).send({ revision: 1 }),
      await agent.post(`/api/conversations/${id}/proposals/bad/reject`).set("Origin", appOrigin).send({ revision: 1 }),
    ];
    expect(attempts.map(response => response.status)).toEqual(attempts.map(() => 400));
    expect(aiService.next).not.toHaveBeenCalled();
  });

  it("keeps drafts and messages of one user's conversations independent", async () => {
    const session = await signIn("independent");
    const first = await createConversation(session);
    const second = await createConversation(session);
    const seen: (string | undefined)[] = [];
    vi.mocked(aiService.next).mockImplementation(async ({ state, message }, previous) => {
      if (previous.length) return reply(`Noted ${message}`);
      seen.push(state.draft.destination?.query);
      return update({ edits: [{ action: "set", field: "destination", query: message }] });
    });

    await turn(session, first, "Airport");
    await turn(session, second, "Harbour");
    await turn(session, first, "Museum");

    expect(seen).toEqual([undefined, undefined, "Airport"]);
    const a = await detail(session, first);
    const b = await detail(session, second);
    expect(a).toMatchObject({ revision: 2, tripIntent: { destination: { query: "Museum" } } });
    expect(b).toMatchObject({ revision: 1, tripIntent: { destination: { query: "Harbour" } } });
    expect(a.messages.map(message => message.content)).toEqual(["Airport", "Noted Airport", "Museum", "Noted Museum"]);
    expect(b.messages.map(message => message.content)).toEqual(["Harbour", "Noted Harbour"]);
  });

  it("lets exactly one of several concurrent commits at the same revision succeed", async () => {
    const session = await signIn("concurrent");
    const id = await createConversation(session);
    const writers = ["One", "Two", "Three", "Four"];
    const results = await Promise.allSettled(writers.map(name =>
      new PrismaConversationStore().commit(session.userId, id, 0, draftState(name), {
        requestId: randomUUID(), messages: pair(name),
      })));

    const winners = results.flatMap((result, index) => result.status === "fulfilled" ? [writers[index]!] : []);
    expect(winners).toHaveLength(1);
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toBeInstanceOf(ConversationConflictError);
    }
    const loaded = await store.load(session.userId, id);
    expect(loaded.revision).toBe(1);
    expect(loaded.state.draft.destination?.query).toBe(winners[0]);
    expect(loaded.state.history).toEqual(pair(winners[0]!));

    const services = [0, 1].map(index => new AiChatService(new PrismaConversationStore(), async () => reply(`Service ${index}`)));
    const prepared = await Promise.all(services.map(service => service.prepare(session.userId, id, 1)));
    const turns = await Promise.allSettled(services.map((service, index) =>
      service.chat(id, session.userId, `Turn ${index}`, null, { prepared: prepared[index]!, expectedRevision: 1 })));
    expect(turns.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(turns.find(result => result.status === "rejected")).toMatchObject({ reason: expect.any(ConversationConflictError) });
    expect(await detail(session, id)).toMatchObject({ revision: 2 });
    expect(await getPrismaClient().conversationMessage.count({ where: { conversationId: id } })).toBe(4);
  });

  it("rejects a duplicate requestId with conversation_conflict", async () => {
    const session = await signIn("duplicate");
    const id = await createConversation(session);
    const requestId = randomUUID();
    await send(session, id, "Plan a drive", 0, requestId).expect(200);
    const before = await snapshot(id);

    for (const revision of [0, 1]) {
      const duplicate = await send(session, id, "Plan a drive", revision, requestId).expect(409);
      expect(duplicate.body.code).toBe("conversation_conflict");
    }
    await expect(store.commit(session.userId, id, 1, draftState("Elsewhere"), { requestId, messages: pair("Again") }))
      .rejects.toBeInstanceOf(ConversationConflictError);
    expect(aiService.next).toHaveBeenCalledTimes(1);
    expect(await snapshot(id)).toEqual(before);

    const other = await createConversation(session);
    await send(session, other, "Plan a drive", 0, requestId).expect(200);
  });

  it("leaves stored data unchanged after failed and cancelled turns", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const session = await signIn("failure");
    const id = await createConversation(session);
    const model = vi.mocked(aiService.next);
    model.mockImplementation(scriptedModel(
      update({ edits: [{ action: "set", field: "destination", query: "Airport" }] }),
      call("ask_user", { field: "origin", question: "Where are you starting?" }),
    ));
    await turn(session, id, "Take me to the Airport");
    const before = await snapshot(id);
    const edit = () => update({ edits: [{ action: "set", field: "origin", query: "Home" }] });

    for (const [error, status] of [[new Error("provider down"), 503], [new AiInvalidOutputError("bad"), 502]] as const) {
      model.mockReset().mockResolvedValueOnce(edit()).mockRejectedValueOnce(error);
      await send(session, id, "Start at Home", 1).expect(status);
      expect(await snapshot(id)).toEqual(before);
    }

    // Cancel through a real HTTP disconnect.
    const started = deferred<AbortSignal>();
    const finish = deferred<ModelStep>();
    model.mockReset().mockResolvedValueOnce(edit()).mockImplementationOnce(async ({ budget }) => {
      started.resolve(budget.signal);
      return finish.promise;
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    try {
      const controller = new AbortController();
      const { port } = server.address() as AddressInfo;
      const pending = fetch(`http://127.0.0.1:${port}/api/conversations/${id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: appOrigin, Cookie: session.cookie },
        body: JSON.stringify({ message: "Start at Home", expectedRevision: 1, requestId: randomUUID() }),
        signal: controller.signal,
      }).catch((error: unknown) => error);
      const signal = await started.promise;
      const aborted = new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      controller.abort();
      await pending;
      await aborted;
      expect(signal.reason).toBeInstanceOf(RequestCancelledError);
      finish.resolve(reply("Too late"));
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(await snapshot(id)).toEqual(before);
    } finally {
      finish.resolve(reply("Too late"));
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }

    // Cancellation inside the commit transaction rolls back every write.
    const budget = new RequestBudget();
    budget.cancel();
    await expect(store.commit(session.userId, id, 1, draftState("Changed"), {
      requestId: randomUUID(), messages: pair("Changed"), assertActive: () => { budget.remaining(); },
    })).rejects.toBeInstanceOf(RequestCancelledError);
    budget.close();
    expect(await snapshot(id)).toEqual(before);

    model.mockReset().mockResolvedValue(reply("Recovered"));
    expect((await turn(session, id, "Try again")).revision).toBe(2);
  });

  it("reloads committed state from a new store instance", async () => {
    const session = await signIn("restart");
    const id = await createConversation(session);
    const location = { id: "cafe", label: "Cafe", latitude: 47.5, longitude: -52.7, resultType: "amenity" };
    const state = draftState("Cafe");
    state.draft.destination!.candidates = [{ candidateId: "c1", rank: 1, location, score: 1, distanceMeters: 100 }];
    state.pending = { field: "destination", question: "Which cafe?" };
    state.choices = [{
      field: "destination", candidateId: "c1",
      option: { id: "choice-1", kind: "place", label: "Cafe", description: "" },
    }];
    state.status = "clarifying";
    state.revision = 3;
    state.gps = { location: { ...location, id: "gps", resultType: "gps" }, capturedAt: new Date().toISOString() };
    state.gpsStatus = "resolved";
    await new PrismaConversationStore().commit(session.userId, id, 0, state, { requestId: randomUUID(), messages: pair("Cafe") });

    const restarted = new PrismaConversationStore();
    const loaded = await restarted.load(session.userId, id);
    expect(loaded).toEqual({ revision: 1, state: { ...state, history: pair("Cafe") } });
    const restored = await detail(session, id);
    expect(restored).toMatchObject({ status: "clarifying", clarificationQuestion: "Which cafe?" });
    expect(restored.messages.at(-1)?.options).toEqual([state.choices[0]!.option]);

    const service = new AiChatService(restarted, async ({ state: current }) => {
      expect(current.draft.destination?.selected).toEqual(location);
      return reply("Continuing");
    });
    const result = await service.chat(id, session.userId, "Cafe", null, { expectedRevision: 1, optionId: "choice-1" });
    expect(result).toMatchObject({ revision: 2, intent: "clarification", clarificationQuestion: null });
  });

  it("keeps a confirmed trip after its conversation is deleted", async () => {
    const session = await signIn("delete");
    const id = await createConversation(session);
    const proposal = await proposeTrip(session, id);
    const confirmed = await session.agent.post(`/api/conversations/${id}/proposals/${proposal.proposalId}/confirm`)
      .set("Origin", appOrigin).send({ revision: proposal.revision, acknowledgeUnknownConstraints: true }).expect(201);
    const tripId = confirmed.body.trip.tripId as string;
    expect((await detail(session, id)).confirmedTrip?.tripId).toBe(tripId);

    await session.agent.delete(`/api/conversations/${id}`).set("Origin", appOrigin).expect(204);
    await session.agent.get(`/api/conversations/${id}`).expect(404);
    const prisma = getPrismaClient();
    expect(await prisma.conversationMessage.count({ where: { conversationId: id } })).toBe(0);
    expect(await prisma.conversationState.count({ where: { conversationId: id } })).toBe(0);
    expect((await session.agent.get(`/api/trips/${tripId}`).expect(200)).body.trip).toEqual(confirmed.body.trip);
    expect((await session.agent.get("/api/trips").expect(200)).body.trips).toHaveLength(1);
  });

  it("lists summaries newest first with cursor pagination", async () => {
    const session = await signIn("list");
    const other = await signIn("list-other");
    await createConversation(other);
    const ids: string[] = [];
    for (let index = 0; index < 5; index++) ids.push(await createConversation(session));
    const prisma = getPrismaClient();
    const base = Date.parse("2026-01-01T00:00:00.000Z");
    for (const [index, conversationId] of ids.entries()) {
      // The first three share a timestamp to exercise the ID tie-breaker.
      const updatedAt = new Date(base + Math.max(0, index - 2) * 1_000);
      await prisma.conversation.update({ where: { conversationId }, data: { updatedAt } });
    }
    await turn(session, ids[0]!, "Bump this one");
    const tied = [ids[1]!, ids[2]!].sort().reverse();
    const expected = [ids[0], ids[4], ids[3], ...tied];

    const collected: ConversationListResponse["conversations"] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = cursor ? `?limit=2&cursor=${cursor}` : "?limit=2";
      const page = (await session.agent.get(`/api/conversations${query}`).expect(200)).body as ConversationListResponse;
      expect(Object.keys(page).sort()).toEqual(["conversations", "nextCursor"]);
      expect(page.conversations.length).toBeLessThanOrEqual(2);
      collected.push(...page.conversations);
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);

    expect(pages).toBe(3);
    expect(collected.map(item => item.conversationId)).toEqual(expected);
    for (const item of collected) {
      expect(Object.keys(item).sort()).toEqual(["conversationId", "createdAt", "title", "updatedAt"]);
    }
    const exact = (await session.agent.get("/api/conversations?limit=5").expect(200)).body as ConversationListResponse;
    expect(exact.nextCursor).toBeNull();
    await session.agent.get("/api/conversations?cursor=invalid").expect(400);
    await session.agent.get("/api/conversations?limit=51").expect(400);
  });

  it("pages through more than 100 messages", async () => {
    const session = await signIn("messages");
    const id = await createConversation(session);
    await getPrismaClient().conversationMessage.createMany({
      data: Array.from({ length: 250 }, (_, index) => ({
        conversationId: id, position: index + 1,
        role: index % 2 ? "ASSISTANT" as const : "USER" as const, content: `Message ${index + 1}`,
      })),
    });
    const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
    const latest = await detail(session, id);
    expect(latest.hasEarlierMessages).toBe(true);
    expect(latest.messages.map(message => message.position)).toEqual(range(151, 250));

    const earlier = async (before: number) =>
      (await session.agent.get(`/api/conversations/${id}/messages?before=${before}`).expect(200)).body as ConversationMessagesResponse;
    const middle = await earlier(151);
    expect(middle.hasEarlierMessages).toBe(true);
    expect(middle.messages.map(message => message.position)).toEqual(range(51, 150));
    const oldest = await earlier(51);
    expect(oldest.hasEarlierMessages).toBe(false);
    expect(oldest.messages.map(message => message.position)).toEqual(range(1, 50));
    expect((await earlier(101)).hasEarlierMessages).toBe(false);
    expect(await earlier(1)).toEqual({ messages: [], hasEarlierMessages: false });

    const next = await turn(session, id, "Continue");
    expect(next.messages.map(message => message.position)).toEqual([251, 252]);
  });

  it("bounds model context while keeping full history and draft requirements", async () => {
    const session = await signIn("context");
    const id = await createConversation(session);
    const model = vi.mocked(aiService.next);
    model.mockImplementation(scriptedModel(
      update({
        edits: [
          { action: "set", field: "origin", query: "Home" },
          { action: "set", field: "destination", query: "Office" },
          { action: "add", field: "stop", query: "Pharmacy", minutes: 10 },
        ],
        constraints: [{ action: "set", type: "maximum_duration", wording: "30 minutes" }],
      }),
      reply("Saved your plan"),
    ));
    const original = "ORIGINAL-REQUEST Home to Office via Pharmacy for 10 minutes within 30 minutes";
    await turn(session, id, original);
    const planned = (await store.load(session.userId, id)).state.draft;
    expect(planned.constraints).toHaveLength(1);

    model.mockImplementation(async ({ message }) => reply(`Answer ${message.slice(0, 8)}`));
    const filler = Array.from({ length: 8 }, (_, index) => `Filler ${index} ${"x".repeat(1_000)}`);
    for (const text of filler) await turn(session, id, text);

    const loaded = await store.load(session.userId, id);
    expect(loaded.state.history).toHaveLength(MAX_HISTORY_MESSAGES);
    expect(loaded.state.history.some(item => item.content === original)).toBe(false);
    expect(loaded.state.draft).toEqual(planned);
    const stored = await snapshot(id);
    expect(stored.messages).toHaveLength(18);
    expect(stored.messages[0]?.content).toBe(original);
    expect(stored.messages[2]?.content).toBe(filler[0]);
    expect(stored.state?.state).not.toHaveProperty("history");

    vi.stubEnv("OPENAI_API_KEY", "test-only");
    vi.stubEnv("OPENAI_MODEL", "gpt-5.4-mini");
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      object: "response", status: "completed",
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Still here" }] }],
    }));
    vi.stubGlobal("fetch", fetcher);
    try {
      model.mockImplementation(realNext);
      const result = await turn(session, id, "What do you remember?");
      expect(result.tripIntent).toMatchObject({
        origin: { query: "Home" },
        destination: { query: "Office" },
        stops: [{ query: "Pharmacy", minutes: 10 }],
        constraints: [{ type: "maximum_duration", wording: "30 minutes" }],
      });
      const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)) as { input: { role: string; content: string }[] };
      const history = body.input.slice(0, -2);
      expect(history.length).toBeGreaterThan(0);
      expect(history.length).toBeLessThanOrEqual(MAX_HISTORY_MESSAGES);
      expect(history.every(item => item.content.length <= 600)).toBe(true);
      expect(history.at(-1)?.content).toBe("Answer Filler 7");
      expect(JSON.stringify(history)).not.toContain("ORIGINAL-REQUEST");
      const context = JSON.parse(body.input.at(-2)!.content) as { draft: unknown };
      expect(context.draft).toEqual(result.tripIntent);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reports an expired proposal when restoring", async () => {
    const session = await signIn("expired");
    const id = await createConversation(session);
    const proposal = await proposeTrip(session, id);
    expect(await detail(session, id)).toMatchObject({ status: "proposed", proposalExpired: false, proposal });

    const loaded = await store.load(session.userId, id);
    loaded.state.proposal!.expiresAt = new Date(Date.now() - 1_000).toISOString();
    loaded.state.choices = [{ option: { id: "route-1", kind: "route", label: "Alternative", description: "" } }];
    await store.commit(session.userId, id, loaded.revision, loaded.state, { messages: [] });

    const restored = await detail(session, id);
    expect(restored).toMatchObject({
      status: "idle", proposal: null, proposalExpired: true, revision: loaded.revision + 1,
      tripIntent: { origin: { query: "Home" }, destination: { query: "Office" } },
    });
    expect(restored.messages.at(-1)?.options).toEqual([]);
    await session.agent.post(`/api/conversations/${id}/proposals/${proposal.proposalId}/confirm`)
      .set("Origin", appOrigin).send({ revision: proposal.revision }).expect(409);
  });

  it("assigns an automatic title once and lets a manual rename take precedence", async () => {
    const session = await signIn("title");
    const automatic = await createConversation(session);
    expect((await detail(session, automatic)).conversation.title).toBe("New chat");
    expect((await turn(session, automatic, "Hello")).conversation.title).toBe("New chat");
    vi.mocked(aiService.next).mockImplementationOnce(async () => update({
      edits: [{ action: "set", field: "origin", query: "Home" }, { action: "set", field: "destination", query: "Office" }],
    }));
    expect((await turn(session, automatic, "Home to Office")).conversation.title).toBe("Home to Office");
    expect((await turn(session, automatic, "Something else")).conversation.title).toBe("Home to Office");

    const renamed = await createConversation(session);
    await session.agent.patch(`/api/conversations/${renamed}`).set("Origin", appOrigin).send({ title: "My commute" }).expect(200);
    vi.mocked(aiService.next).mockImplementationOnce(async () => update({
      edits: [{ action: "set", field: "destination", query: "Airport" }],
    }));
    expect((await turn(session, renamed, "Go to the Airport")).conversation.title).toBe("My commute");

    // A rename made while a turn is running also wins.
    const racing = await createConversation(session);
    const started = deferred<void>();
    const finish = deferred<ModelStep>();
    vi.mocked(aiService.next).mockImplementationOnce(async () => {
      started.resolve();
      return finish.promise;
    });
    const pending = turn(session, racing, "Weekend drive");
    await started.promise;
    await session.agent.patch(`/api/conversations/${racing}`).set("Origin", appOrigin).send({ title: "Weekend" }).expect(200);
    finish.resolve(reply("Sure"));
    expect((await pending).conversation.title).toBe("Weekend");
    expect((await detail(session, racing)).conversation.title).toBe("Weekend");
  });
});
