import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ConversationDetail, TripProposal } from "@gosmart/shared";
import { describe, expect, it, vi } from "vitest";
import { AiChatPanel } from "../components/dashboard/AiChatPanel";
import { conversationDetail, conversationSummary, messageRecord, turnResponse } from "./conversation.mock";

const proposal: TripProposal = {
  proposalId: "10000000-0000-4000-8000-000000000001", revision: 1, expiresAt: "2099-01-01T00:00:00.000Z",
  origin: { id: "a", label: "Home", latitude: 47, longitude: -52, resultType: "verified", estimatedStopDurationSeconds: 0 },
  destination: { id: "b", label: "Airport", latitude: 48, longitude: -53, resultType: "verified", estimatedStopDurationSeconds: 0 },
  waypoints: [], route: { geometry: { type: "MultiLineString", coordinates: [[[-52, 47], [-53, 48]]] }, distanceMeters: 1000, durationSeconds: 300, legs: [] },
  totalDistanceMeters: 1000, estimatedDrivingDurationSeconds: 300, estimatedStopDurationSeconds: 0,
  assumptions: [], unresolvedConstraints: [], explanation: "Verified proposal",
};

function stored(id: string, title: string, updatedAt: string, overrides: Partial<ConversationDetail> = {}) {
  return conversationDetail({
    conversation: conversationSummary({ conversationId: id, title, updatedAt }),
    revision: 1,
    messages: [messageRecord(1, "user", `Ask ${title}`), messageRecord(2, "assistant", `Reply ${title}`)],
    ...overrides,
  });
}

function installApi(initial: ConversationDetail[], turn?: (id: string, body: Record<string, unknown>) => Response | Promise<Response>) {
  const store = new Map(initial.map(item => [item.conversation.conversationId, item]));
  const calls: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    calls.push({ method, url, body });
    if (url === "/api/conversations" && method === "GET") {
      return Response.json({ conversations: [...store.values()].map(item => item.conversation), nextCursor: null });
    }
    if (url === "/api/conversations" && method === "POST") {
      const created = conversationDetail({ conversation: conversationSummary({ conversationId: "fresh", title: "New chat", updatedAt: "2026-12-28T00:00:00.000Z" }) });
      store.set("fresh", created);
      return Response.json(created, { status: 201 });
    }
    const [, id = "", rest] = url.match(/^\/api\/conversations\/([^/?]+)(.*)$/) ?? [];
    const current = store.get(id);
    if (!current) return Response.json({ error: "Conversation not found" }, { status: 404 });
    if (rest === "/messages" && method === "POST") return turn!(id, body!);
    if (rest?.startsWith("/messages?before=")) {
      return Response.json({ messages: [messageRecord(0, "assistant", "Oldest reply")], hasEarlierMessages: false });
    }
    if (method === "PATCH") {
      const conversation = { ...current.conversation, title: String(body!.title) };
      store.set(id, { ...current, conversation });
      return Response.json({ conversation });
    }
    if (method === "DELETE") {
      store.delete(id);
      return new Response(null, { status: 204 });
    }
    return Response.json(current);
  }));
  return { calls, store };
}

const older = stored("older", "Library", "2026-12-26T10:00:00.000Z");
const newer = stored("newer", "Airport", "2026-12-27T10:00:00.000Z", { status: "proposed", proposal });

describe("persistent conversations", () => {
  it("reopens the remembered conversation and isolates switching", async () => {
    window.localStorage.setItem("gosmart.activeConversation.user-1", "older");
    let finish: ((response: Response) => void) | undefined;
    const { calls } = installApi([newer, older], () => new Promise<Response>(resolve => { finish = resolve; }));
    const onProposalChange = vi.fn();
    const onConversationRestore = vi.fn();
    const onConversationLeave = vi.fn();
    const user = userEvent.setup();
    render(<AiChatPanel userId="user-1" onProposalChange={onProposalChange} onConversationRestore={onConversationRestore} onConversationLeave={onConversationLeave} />);

    expect(await screen.findByText("Reply Library")).toBeVisible();
    await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), "Still planning");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await user.click(screen.getByRole("button", { name: "Conversations: Library" }));
    const list = screen.getByRole("region", { name: "Conversations" });
    expect(within(list).getByRole("button", { name: /^Library/ })).toHaveAttribute("aria-current", "true");
    await user.click(within(list).getByRole("button", { name: /^Airport/ }));

    expect(await screen.findByText("Reply Airport")).toBeVisible();
    expect(onConversationRestore).toHaveBeenCalledWith(proposal, null);
    expect(window.localStorage.getItem("gosmart.activeConversation.user-1")).toBe("newer");
    await act(async () => {
      finish?.(Response.json({
        ...turnResponse({ message: "Late", intent: "plan_trip", tripIntent: {}, clarificationQuestion: null, proposal, locationRequest: null }, 2),
        conversation: older.conversation,
      }));
    });
    expect(screen.queryByText("Late")).not.toBeInTheDocument();
    expect(onProposalChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(await screen.findByRole("heading", { name: "Plan with GoSmart" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(calls.filter(call => call.method === "POST" && call.url === "/api/conversations")).toHaveLength(1);
    expect(calls.some(call => call.url.endsWith("/reject"))).toBe(false);
    expect(onConversationLeave).toHaveBeenCalled();
  });

  it("renames and deletes conversations", async () => {
    installApi([newer, older]);
    const user = userEvent.setup();
    render(<AiChatPanel userId="user-1" />);
    await screen.findByText("Reply Airport");
    await user.click(screen.getByRole("button", { name: "Conversations: Airport" }));
    await user.click(screen.getByRole("button", { name: "Rename Airport" }));
    const field = screen.getByRole("textbox", { name: "Conversation title" });
    await user.clear(field);
    await user.type(field, "Flight");
    await user.click(screen.getByRole("button", { name: "Save title" }));
    expect(await screen.findByRole("button", { name: "Conversations: Flight" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Delete Flight" }));
    expect(screen.getByText(/Saved trips from it are kept/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByRole("button", { name: "Conversations: Library" })).toBeVisible();
  });

  it("reloads after a conflict, refreshes an expired route and loads earlier messages", async () => {
    const expired = stored("older", "Library", "2026-12-26T10:00:00.000Z", { proposalExpired: true, hasEarlierMessages: true });
    let attempts = 0;
    const { calls, store } = installApi([expired], (id, body) => {
      attempts += 1;
      if (attempts === 1) {
        store.set(id, { ...expired, revision: 5 });
        return Response.json({ error: "Changed", code: "conversation_conflict" }, { status: 409 });
      }
      return Response.json({
        ...turnResponse({ message: "Recalculated", intent: "plan_trip", tripIntent: {}, clarificationQuestion: null, proposal, locationRequest: null }, 6, String(body.message)),
        conversation: expired.conversation,
      });
    });
    const user = userEvent.setup();
    render(<AiChatPanel currentLocation={{ id: "gps", label: "Here", latitude: 47, longitude: -52, resultType: "gps", capturedAt: "2020-01-01T00:00:00.000Z" }} />);
    await user.click(await screen.findByRole("button", { name: "Load earlier messages" }));
    expect(await screen.findByText("Oldest reply")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Refresh route" }));
    expect(await screen.findByText(/updated elsewhere/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Refresh route" }));
    expect(await screen.findByText("Recalculated")).toBeVisible();
    const turns = calls.filter(call => call.method === "POST" && call.url.endsWith("/messages"));
    expect(turns[0]?.body).toMatchObject({ message: "Please recalculate my route.", expectedRevision: 1, currentLocation: null });
    expect(turns[1]?.body).toMatchObject({ expectedRevision: 5 });
    expect(turns[0]?.body?.requestId).not.toBe(turns[1]?.body?.requestId);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Refresh route" })).not.toBeInTheDocument());
  });
});
