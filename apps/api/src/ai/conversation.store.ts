import {
  createEmptyTripIntent,
  type StructuredTripIntent,
} from "./ai.schemas.js";
import type { TripProposal } from "@gosmart/shared";

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ConversationState {
  history: ConversationMessage[];
  tripIntent: StructuredTripIntent;
  proposal: TripProposal | null;
}

interface StoredConversation extends ConversationState {
  updatedAt: number;
}

const MAX_HISTORY_MESSAGES = 12;
const MAX_SESSIONS = 500;
const SESSION_IDLE_TTL_MS = 30 * 60 * 1_000;

function emptyState(): ConversationState {
  return { history: [], tripIntent: createEmptyTripIntent(), proposal: null };
}

export class ConversationStore {
  private readonly sessions = new Map<string, StoredConversation>();

  get(sessionId: string): ConversationState {
    this.prune();
    const stored = this.sessions.get(sessionId);
    return stored
      ? structuredClone({ history: stored.history, tripIntent: stored.tripIntent, proposal: stored.proposal })
      : emptyState();
  }

  set(sessionId: string, state: ConversationState): void {
    this.prune();
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, {
      history: state.history.slice(-MAX_HISTORY_MESSAGES),
      tripIntent: structuredClone(state.tripIntent),
      proposal: structuredClone(state.proposal),
      updatedAt: Date.now(),
    });
    while (this.sessions.size > MAX_SESSIONS) {
      const oldestSessionId = this.sessions.keys().next().value as string | undefined;
      if (oldestSessionId === undefined) break;
      this.sessions.delete(oldestSessionId);
    }
  }

  delete(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  clear(): void {
    this.sessions.clear();
  }

  private prune(): void {
    const expiredBefore = Date.now() - SESSION_IDLE_TTL_MS;
    for (const [sessionId, state] of this.sessions) {
      if (state.updatedAt < expiredBefore) this.sessions.delete(sessionId);
    }
  }
}

export const conversationStore = new ConversationStore();
