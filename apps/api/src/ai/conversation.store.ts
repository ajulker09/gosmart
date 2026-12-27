import type { ConversationState } from "./agent-contracts.js";

export type { ConversationState } from "./agent-contracts.js";
export type ConversationMessage = ConversationState["history"][number];
export type CurrentLocationStatus = ConversationState["gpsStatus"];
export type StoredChoice = ConversationState["choices"][number];

interface StoredConversation {
  state: ConversationState;
  updatedAt: number;
}

const MAX_HISTORY_MESSAGES = 12;
const MAX_SESSIONS = 500;
const MAX_TOOL_CACHE = 50;
const SESSION_IDLE_TTL_MS = 30 * 60 * 1_000;

export function createEmptyConversationState(): ConversationState {
  return {
    draft: { origin: null, destination: null, stops: [], constraints: [], allowReorder: false },
    history: [],
    pending: null,
    choices: [],
    gps: null,
    gpsStatus: "unknown",
    route: null,
    baseline: null,
    candidateRoutes: [],
    proposal: null,
    alternatives: [],
    revision: 0,
    status: "idle",
    cache: [],
  };
}

export class ConversationStore {
  private readonly sessions = new Map<string, StoredConversation>();

  get(sessionId: string): ConversationState {
    this.prune();
    const stored = this.sessions.get(sessionId);
    return stored ? structuredClone(stored.state) : createEmptyConversationState();
  }

  set(sessionId: string, state: ConversationState): void {
    this.prune();
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, {
      state: structuredClone({
        ...state,
        history: state.history.slice(-MAX_HISTORY_MESSAGES),
        cache: state.cache.slice(-MAX_TOOL_CACHE),
      }),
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
