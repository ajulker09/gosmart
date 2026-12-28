import { randomUUID } from "node:crypto";
import type { ConversationMessageRecord, ConversationSummary } from "@gosmart/shared";
import {
  CONVERSATION_SCHEMA_VERSION, ConversationConflictError, createEmptyConversationState,
  decodeConversationState, encodeConversationState,
  type CommittedConversation, type ConversationState, type ConversationStore,
  type LoadedConversation, type TurnMessages,
} from "../src/ai/conversation.store.js";

interface StoredConversation {
  summary: ConversationSummary;
  revision: number;
  state: unknown;
  messages: ConversationMessageRecord[];
  requests: Set<string>;
}

/** In-memory stand-in for the Prisma store. Conversations are created on first use. */
export class MemoryConversationStore implements ConversationStore {
  private readonly conversations = new Map<string, StoredConversation>();

  private entry(userId: string, conversationId: string): StoredConversation {
    const key = `${userId}:${conversationId}`;
    let stored = this.conversations.get(key);
    if (!stored) {
      const now = new Date().toISOString();
      stored = {
        summary: { conversationId, title: "New chat", createdAt: now, updatedAt: now },
        revision: 0,
        state: encodeConversationState(createEmptyConversationState()),
        messages: [],
        requests: new Set(),
      };
      this.conversations.set(key, stored);
    }
    return stored;
  }

  private snapshot(stored: StoredConversation): ConversationState {
    return decodeConversationState(structuredClone(stored.state), CONVERSATION_SCHEMA_VERSION,
      stored.messages.map(({ role, content }) => ({ role, content })));
  }

  /** Inspect the latest stored state for a conversation ID. */
  get(conversationId: string): ConversationState {
    for (const stored of this.conversations.values()) {
      if (stored.summary.conversationId === conversationId) return this.snapshot(stored);
    }
    return createEmptyConversationState();
  }

  set(userId: string, conversationId: string, state: ConversationState): void {
    this.entry(userId, conversationId).state = encodeConversationState(state);
  }

  async load(userId: string, conversationId: string): Promise<LoadedConversation> {
    const stored = this.entry(userId, conversationId);
    return { state: this.snapshot(stored), revision: stored.revision };
  }

  async hasRequest(userId: string, conversationId: string, requestId: string): Promise<boolean> {
    return this.entry(userId, conversationId).requests.has(requestId);
  }

  async commit(
    userId: string, conversationId: string, expectedRevision: number,
    state: ConversationState, turn: TurnMessages,
  ): Promise<CommittedConversation> {
    const stored = this.entry(userId, conversationId);
    const encoded = encodeConversationState(state);
    if (stored.revision !== expectedRevision || turn.requestId && stored.requests.has(turn.requestId)) {
      throw new ConversationConflictError();
    }
    turn.assertActive?.();
    const options = state.choices.map(choice => choice.option);
    const createdAt = new Date().toISOString();
    const messages: ConversationMessageRecord[] = [];
    if (turn.replaceLastAssistant) {
      const last = stored.messages.at(-1);
      if (last?.role !== "assistant") throw new ConversationConflictError();
      last.content = turn.messages[0]!.content;
      messages.push({ ...last, options });
    } else {
      for (const { role, content } of turn.messages) {
        const record = {
          messageId: randomUUID(), position: stored.messages.length + 1, role, content, options: [], createdAt,
        };
        stored.messages.push(record);
        messages.push({ ...record, options: role === "assistant" ? options : [] });
      }
    }
    stored.state = encoded;
    stored.revision += 1;
    if (turn.requestId) stored.requests.add(turn.requestId);
    stored.summary = { ...stored.summary, updatedAt: createdAt };
    return { conversation: stored.summary, revision: stored.revision, messages };
  }
}
