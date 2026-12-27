import type { AiChatResponse, ConversationDetail, ConversationMessageRecord, ConversationSummary, ConversationTurnResponse } from "@gosmart/shared";

export const CONVERSATION_ID = "20000000-0000-4000-8000-000000000001";
export const CHAT_URL = `/api/conversations/${CONVERSATION_ID}/messages`;

export function conversationSummary(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    conversationId: CONVERSATION_ID,
    title: "New conversation",
    createdAt: "2026-12-27T10:00:00.000Z",
    updatedAt: "2026-12-27T10:00:00.000Z",
    ...overrides,
  };
}

export function conversationDetail(overrides: Partial<ConversationDetail> = {}): ConversationDetail {
  return {
    conversation: conversationSummary(),
    revision: 0,
    messages: [],
    hasEarlierMessages: false,
    status: "idle",
    tripIntent: {},
    clarificationQuestion: null,
    proposal: null,
    proposalExpired: false,
    confirmedTrip: null,
    ...overrides,
  };
}

export function messageRecord(position: number, role: ConversationMessageRecord["role"], content: string, options: ConversationMessageRecord["options"] = []): ConversationMessageRecord {
  return { messageId: `message-${position}`, position, role, content, options, createdAt: "2026-12-27T10:00:00.000Z" };
}

export function turnResponse(reply: AiChatResponse, revision = 1, userMessage = "Request"): ConversationTurnResponse {
  return {
    ...reply,
    conversation: conversationSummary({ title: userMessage }),
    revision,
    messages: [
      messageRecord(revision * 2 - 2, "user", userMessage),
      messageRecord(revision * 2 - 1, "assistant", reply.message, reply.options ?? []),
    ],
  };
}

/** Answers conversation management calls and adapts chat replies to the per-conversation contract. */
export function withConversations(chatFetch: typeof fetch): typeof fetch {
  let revision = 0;
  return async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/conversations" && method === "GET") return Response.json({ conversations: [], nextCursor: null });
    if (url === "/api/conversations" && method === "POST") return Response.json(conversationDetail(), { status: 201 });
    const response = await chatFetch(input, init);
    if (!response.ok) return response;
    if (url === CHAT_URL) {
      const request = JSON.parse(String(init?.body)) as { message: string };
      revision += 1;
      return Response.json(turnResponse(await response.json() as AiChatResponse, revision, request.message));
    }
    if (url.endsWith("/confirm")) {
      revision += 1;
      return Response.json({ ...await response.json() as object, conversationRevision: revision }, { status: response.status });
    }
    return response;
  };
}
