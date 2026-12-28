import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AiChatResponse, ClarificationOption, ConversationDetail, SavedTrip, TripProposal } from "@gosmart/shared";
import { describe, expect, it, vi } from "vitest";
import { AiChatPanel } from "../components/dashboard/AiChatPanel";
import { conversationDetail, conversationSummary, messageRecord } from "./conversation.mock";

function makeProposal(id: string, destination: string): TripProposal {
  return {
    proposalId: id, revision: 1, expiresAt: "2099-01-01T00:00:00.000Z",
    origin: { id: "home", label: "Home", latitude: 47, longitude: -52, resultType: "verified", estimatedStopDurationSeconds: 0 },
    destination: { id: destination, label: destination, latitude: 48, longitude: -53, resultType: "verified", estimatedStopDurationSeconds: 0 },
    waypoints: [], route: { geometry: { type: "MultiLineString", coordinates: [[[-52, 47], [-53, 48]]] }, distanceMeters: 1000, durationSeconds: 300, legs: [] },
    totalDistanceMeters: 1000, estimatedDrivingDurationSeconds: 300, estimatedStopDurationSeconds: 0,
    assumptions: [], unresolvedConstraints: [], explanation: `Route to ${destination}`,
  };
}

const alphaProposal = makeProposal("10000000-0000-4000-8000-00000000000a", "Alpha Place");
const betaProposal = makeProposal("10000000-0000-4000-8000-00000000000b", "Beta Place");

const savedTrip: SavedTrip = {
  tripId: "11111111-1111-4111-8111-111111111111",
  status: "PLANNED",
  totalDistanceMeters: 1_000,
  estimatedDurationSeconds: 300,
  createdAt: "2026-12-21T12:00:00.000Z",
  updatedAt: "2026-12-21T12:00:00.000Z",
  completedAt: null,
  stops: [alphaProposal.origin, alphaProposal.destination].map((location, index) => ({
    stopId: `s${index}`, position: index, type: index === 0 ? "ORIGIN" : "DESTINATION",
    name: location.label, address: location.label, latitude: location.latitude, longitude: location.longitude,
    providerPlaceId: location.id, estimatedDurationSeconds: 0, status: "PENDING",
  })),
};

function stored(id: string, title: string, updatedAt: string, overrides: Partial<ConversationDetail> = {}) {
  return conversationDetail({
    conversation: conversationSummary({ conversationId: id, title, updatedAt }),
    revision: 1,
    messages: [messageRecord(1, "user", `Ask ${title}`), messageRecord(2, "assistant", `Reply ${title}`)],
    ...overrides,
  });
}

const alpha = stored("alpha", "Alpha", "2026-12-27T10:00:00.000Z");
const beta = stored("beta", "Beta", "2026-12-26T10:00:00.000Z", { revision: 4 });
const gamma = stored("gamma", "Gamma", "2026-12-25T10:00:00.000Z", { status: "proposed", proposal: alphaProposal });

function turn(detail: ConversationDetail, message: string, overrides: Partial<AiChatResponse> = {}, userMessage = "Next") {
  const revision = detail.revision + 1;
  const options = overrides.options ?? [];
  const last = detail.messages.at(-1)?.position ?? 0;
  return Response.json({
    message, intent: "plan_trip", tripIntent: {}, clarificationQuestion: null, proposal: null, locationRequest: null,
    ...overrides,
    conversation: detail.conversation,
    revision,
    messages: [messageRecord(last + 1, "user", userMessage), messageRecord(last + 2, "assistant", message, options)],
  });
}

function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve: (response: Response) => act(async () => { resolve(response); await promise; }) };
}

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
  signal: AbortSignal | null | undefined;
}

/** A fetch stub that ignores aborts, so late responses still reach the caller. */
function installApi(initial: ConversationDetail[]) {
  const store = new Map(initial.map(item => [item.conversation.conversationId, item]));
  const calls: Call[] = [];
  const held = new Map<string, Promise<Response>[]>();
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    calls.push({ method, url, body, signal: init?.signal });
    const next = held.get(`${method} ${url}`)?.shift();
    if (next) return next;
    if (url === "/api/conversations" && method === "GET") {
      return Response.json({ conversations: [...store.values()].map(item => item.conversation), nextCursor: null });
    }
    const id = url.match(/^\/api\/conversations\/([^/?]+)$/)?.[1];
    const current = id ? store.get(id) : undefined;
    if (current && method === "GET") return Response.json(current);
    return Response.json({ error: "Unexpected request" }, { status: 500 });
  }));
  function hold(method: string, url: string) {
    const pending = deferred();
    const key = `${method} ${url}`;
    held.set(key, [...held.get(key) ?? [], pending.promise]);
    return pending;
  }
  return { calls, hold, store };
}

function renderPanel() {
  const callbacks = {
    onProposalChange: vi.fn(), onTripConfirmed: vi.fn(), onConversationRestore: vi.fn(), onConversationLeave: vi.fn(),
  };
  render(<AiChatPanel userId="user-1" {...callbacks} />);
  return { user: userEvent.setup(), ...callbacks };
}

type User = ReturnType<typeof userEvent.setup>;

async function switchTo(user: User, title: string) {
  await user.click(screen.getByRole("button", { name: /^Conversations: / }));
  const list = screen.getByRole("region", { name: "Conversations" });
  await user.click(within(list).getByRole("button", { name: new RegExp(`^${title}`) }));
}

async function send(user: User, message: string) {
  await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), message);
  await user.click(screen.getByRole("button", { name: "Send message" }));
}

describe("conversation isolation", () => {
  it("ignores a stale conversation load after switching again", async () => {
    const { calls, hold } = installApi([alpha, beta, gamma]);
    const { user, onConversationRestore } = renderPanel();
    await screen.findByText("Reply Alpha");

    const late = hold("GET", "/api/conversations/gamma");
    await switchTo(user, "Gamma");
    expect(screen.getByText("Loading conversation…")).toBeVisible();
    await switchTo(user, "Beta");
    expect(await screen.findByText("Reply Beta")).toBeVisible();
    expect(calls.find(call => call.url === "/api/conversations/gamma")?.signal?.aborted).toBe(true);

    await late.resolve(Response.json(gamma));
    expect(screen.getByRole("button", { name: "Conversations: Beta" })).toBeVisible();
    expect(screen.getByText("Reply Beta")).toBeVisible();
    expect(screen.queryByText("Reply Gamma")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "AI trip proposal" })).not.toBeInTheDocument();
    expect(onConversationRestore).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("gosmart.activeConversation.user-1")).toBe("beta");

    const failed = hold("GET", "/api/conversations/alpha");
    await switchTo(user, "Alpha");
    await switchTo(user, "Beta");
    await screen.findByText("Reply Beta");
    await failed.resolve(Response.json({ error: "Down" }, { status: 503 }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Reply Beta")).toBeVisible();
  });

  it("ignores stale earlier messages and a stale new chat", async () => {
    const { hold } = installApi([{ ...alpha, hasEarlierMessages: true }, beta]);
    const { user } = renderPanel();
    await screen.findByText("Reply Alpha");

    const earlier = hold("GET", "/api/conversations/alpha/messages?before=1");
    await user.click(screen.getByRole("button", { name: "Load earlier messages" }));
    const created = hold("POST", "/api/conversations");
    await user.click(screen.getByRole("button", { name: "New chat" }));
    await switchTo(user, "Beta");
    await screen.findByText("Reply Beta");

    await earlier.resolve(Response.json({ messages: [messageRecord(0, "assistant", "Old Alpha")], hasEarlierMessages: false }));
    await created.resolve(Response.json(conversationDetail({
      conversation: conversationSummary({ conversationId: "fresh", title: "New chat", updatedAt: "2026-12-28T00:00:00.000Z" }),
    }), { status: 201 }));
    expect(screen.queryByText("Old Alpha")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Conversations: Beta" })).toBeVisible();
    expect(screen.getByText("Reply Beta")).toBeVisible();
    expect(window.localStorage.getItem("gosmart.activeConversation.user-1")).toBe("beta");
  });

  it("aborts an in-flight turn on switch and keeps the new conversation independent", async () => {
    const { calls, hold } = installApi([alpha, beta]);
    const { user, onProposalChange, onConversationLeave } = renderPanel();
    await screen.findByText("Reply Alpha");

    const alphaTurn = hold("POST", "/api/conversations/alpha/messages");
    await send(user, "Plan Alpha");
    expect(screen.getByText("GoSmart is responding…")).toBeVisible();
    const leaves = onConversationLeave.mock.calls.length;
    await switchTo(user, "Beta");
    await screen.findByText("Reply Beta");
    expect(onConversationLeave.mock.calls.length).toBe(leaves + 1);
    expect(calls.find(call => call.method === "POST")?.signal?.aborted).toBe(true);
    expect(screen.queryByText("GoSmart is responding…")).not.toBeInTheDocument();
    expect(screen.queryByText("Plan Alpha")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message GoSmart" })).toHaveValue("");

    const betaTurn = hold("POST", "/api/conversations/beta/messages");
    await send(user, "Plan Beta");
    await alphaTurn.resolve(turn(alpha, "Late Alpha", { proposal: alphaProposal }, "Plan Alpha"));
    expect(screen.getByText("GoSmart is responding…")).toBeVisible();
    expect(screen.queryByText("Late Alpha")).not.toBeInTheDocument();
    expect(onProposalChange).not.toHaveBeenCalled();

    await betaTurn.resolve(turn(beta, "Done Beta", { proposal: betaProposal }, "Plan Beta"));
    expect(await screen.findByText("Done Beta")).toBeVisible();
    expect(onProposalChange).toHaveBeenCalledExactlyOnceWith(betaProposal);
    expect(calls.find(call => call.url === "/api/conversations/beta/messages")?.body).toMatchObject({ expectedRevision: 4 });
    expect(screen.getByRole("button", { name: "Conversations: Beta" })).toBeVisible();
  });

  it.each([
    ["conflict", 409, { error: "Changed", code: "conversation_conflict" }],
    ["failure", 503, { error: "Late failure", destinationQuery: "Alpha Place" }],
  ])("drops a late %s from a conversation that was left", async (_label, status, body) => {
    const { calls, hold } = installApi([alpha, beta]);
    const { user } = renderPanel();
    await screen.findByText("Reply Alpha");
    const late = hold("POST", "/api/conversations/alpha/messages");
    await send(user, "Plan Alpha");
    await switchTo(user, "Beta");
    await screen.findByText("Reply Beta");
    await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), "Beta draft");

    await late.resolve(Response.json(body, { status }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/updated elsewhere/)).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message GoSmart" })).toHaveValue("Beta draft");
    expect(calls.filter(call => call.url === "/api/conversations/alpha")).toHaveLength(1);
  });

  it("keeps an in-flight confirmation out of the next conversation", async () => {
    const proposed = { ...alpha, status: "proposed" as const, proposal: alphaProposal };
    const { calls, hold, store } = installApi([proposed, beta]);
    const { user, onTripConfirmed, onConversationRestore } = renderPanel();
    await screen.findByText("Reply Alpha");
    const confirmation = hold("POST", `/api/conversations/alpha/proposals/${alphaProposal.proposalId}/confirm`);
    await user.click(screen.getByRole("button", { name: "Confirm trip" }));
    await switchTo(user, "Beta");
    await screen.findByText("Reply Beta");
    onConversationRestore.mockClear();

    await switchTo(user, "Alpha");
    expect(screen.getByText("Loading conversation…")).toBeVisible();
    expect(calls.filter(call => call.url === "/api/conversations/alpha")).toHaveLength(1);
    await switchTo(user, "Beta");
    await screen.findByText("Reply Beta");

    store.set("alpha", { ...proposed, revision: 2, status: "confirmed", proposal: null, confirmedTrip: savedTrip });
    await confirmation.resolve(Response.json({
      trip: savedTrip, proposalId: alphaProposal.proposalId, revision: 1, conversationRevision: 2,
    }, { status: 201 }));
    expect(onTripConfirmed).not.toHaveBeenCalled();
    expect(onConversationRestore).not.toHaveBeenCalled();
    expect(screen.queryByText(/Saved trip for this conversation/)).not.toBeInTheDocument();

    await switchTo(user, "Alpha");
    expect(await screen.findByText(/Saved trip for this conversation: Home → Alpha Place/)).toBeVisible();
    expect(onConversationRestore).toHaveBeenCalledExactlyOnceWith(null, savedTrip);
  });

  it("restores clarification options and answers them in the same conversation", async () => {
    const options: ClarificationOption[] = [
      { id: "opt-1", kind: "place", label: "Harbour Cafe", description: "1 Water Street" },
      { id: "opt-2", kind: "place", label: "Hill Cafe", description: "2 Hill Road" },
      { id: "opt-3", kind: "delegate", label: "Choose for me", description: "Use the highest-ranked match" },
    ];
    const stale: ClarificationOption = { id: "old", kind: "place", label: "Old option", description: "" };
    const clarifying = stored("alpha", "Alpha", "2026-12-27T10:00:00.000Z", {
      revision: 2,
      status: "clarifying",
      clarificationQuestion: "Which cafe?",
      messages: [
        messageRecord(1, "user", "Coffee"),
        messageRecord(2, "assistant", "Earlier question", [stale]),
        messageRecord(3, "user", "Near the harbour"),
        messageRecord(4, "assistant", "Which cafe?", options),
      ],
    });
    const { calls, hold } = installApi([clarifying, beta]);
    const { user, onProposalChange } = renderPanel();
    expect(await screen.findByRole("button", { name: /Harbour Cafe/ })).toBeEnabled();
    expect(screen.getByText("2 Hill Road")).toBeVisible();
    expect(screen.getByRole("button", { name: /Choose for me/ })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Old option/ })).not.toBeInTheDocument();

    await switchTo(user, "Beta");
    await screen.findByText("Reply Beta");
    expect(screen.queryByRole("button", { name: /Harbour Cafe/ })).not.toBeInTheDocument();
    await switchTo(user, "Alpha");
    const choice = await screen.findByRole("button", { name: /Hill Cafe/ });

    const next: ClarificationOption = { id: "opt-4", kind: "place", label: "Corner Fuel", description: "3 Main Street" };
    const answer = hold("POST", "/api/conversations/alpha/messages");
    await user.click(choice);
    expect(choice).toBeDisabled();
    await waitFor(() => expect(calls.find(call => call.method === "POST")?.body).toMatchObject({
      message: "Hill Cafe", optionId: "opt-2", expectedRevision: 2,
    }));
    await answer.resolve(turn(clarifying, "Which gas station?", {
      intent: "clarification", clarificationQuestion: "Which gas station?", options: [next],
    }, "Hill Cafe"));
    const fuel = await screen.findByRole("button", { name: /Corner Fuel/ });
    expect(screen.queryByRole("button", { name: /Hill Cafe/ })).not.toBeInTheDocument();

    const afterAnswer = { ...clarifying, revision: 3, messages: [...clarifying.messages, messageRecord(5, "user", "Hill Cafe"), messageRecord(6, "assistant", "Which gas station?")] };
    const finish = hold("POST", "/api/conversations/alpha/messages");
    await user.click(fuel);
    await finish.resolve(turn(afterAnswer, "Here is your route", { proposal: alphaProposal }, "Corner Fuel"));
    expect(await screen.findByRole("region", { name: "AI trip proposal" })).toBeVisible();
    expect(calls.filter(call => call.method === "POST").at(-1)?.body).toMatchObject({ optionId: "opt-4", expectedRevision: 3 });
    expect(onProposalChange).toHaveBeenCalledExactlyOnceWith(alphaProposal);
    expect(screen.queryByRole("button", { name: /Corner Fuel/ })).not.toBeInTheDocument();
  });
});
