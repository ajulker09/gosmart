import type { ExecutionPlan } from "./execution-plan.js";
import {
  createEmptyTripIntent,
  type StructuredTripIntent,
} from "./ai.schemas.js";
import type {
  PendingClarification,
  ResolvedLocation,
} from "./location-resolution.js";
import type { ClarificationOption, LocationResult, TripProposal } from "@gosmart/shared";
import type { IntentExtraction } from "./ai.schemas.js";
import type { ToolResult } from "./tool-registry.js";

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export type CurrentLocationStatus =
  | "unknown"
  | "requested"
  | "resolved"
  | "denied"
  | "unavailable"
  | "timeout"
  | "stale";

export interface CachedToolResult {
  signature: string;
  name: string;
  result: ToolResult<unknown>;
}

export interface StoredChoice {
  option: ClarificationOption;
  candidateId?: string;
  route?: TripProposal;
  constraintId?: string;
}

export interface ConversationState {
  choices?: StoredChoice[];
  history: ConversationMessage[];
  tripIntent: StructuredTripIntent;
  proposal: TripProposal | null;
  locations: ResolvedLocation[];
  pendingClarification: PendingClarification | null;
  currentLocation: LocationResult | null;
  currentLocationStatus: CurrentLocationStatus;
  currentLocationCapturedAt: string | null;
  pendingResumeMessage: string | null;
  toolCache: CachedToolResult[];
  lastClarificationKey: string | null;
  pendingPlan?: ExecutionPlan | null | undefined;
  lastExtraction: IntentExtraction | null;
}

interface StoredConversation extends ConversationState {
  updatedAt: number;
}

const MAX_HISTORY_MESSAGES = 12;
const MAX_SESSIONS = 500;
const MAX_TOOL_CACHE = 50;
const SESSION_IDLE_TTL_MS = 30 * 60 * 1_000;

export function createEmptyConversationState(): ConversationState {
  return {
    history: [],
    tripIntent: createEmptyTripIntent(),
    proposal: null,
    locations: [],
    pendingClarification: null,
    currentLocation: null,
    currentLocationStatus: "unknown",
    currentLocationCapturedAt: null,
    pendingResumeMessage: null,
    toolCache: [],
    lastClarificationKey: null,
    lastExtraction: null,
  };
}

function cloneState(state: ConversationState): ConversationState {
  return structuredClone({
    choices: state.choices ?? [],
    history: state.history,
    tripIntent: state.tripIntent,
    proposal: state.proposal,
    locations: state.locations,
    pendingClarification: state.pendingClarification,
    currentLocation: state.currentLocation,
    currentLocationStatus: state.currentLocationStatus,
    currentLocationCapturedAt: state.currentLocationCapturedAt,
    pendingResumeMessage: state.pendingResumeMessage,
    toolCache: state.toolCache,
    lastClarificationKey: state.lastClarificationKey,
    pendingPlan: state.pendingPlan,
    lastExtraction: state.lastExtraction,
  });
}

export class ConversationStore {
  private readonly sessions = new Map<string, StoredConversation>();

  get(sessionId: string): ConversationState {
    this.prune();
    const stored = this.sessions.get(sessionId);
    return stored ? cloneState(stored) : createEmptyConversationState();
  }

  set(sessionId: string, state: ConversationState): void {
    this.prune();
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, {
      ...cloneState(state),
      history: state.history.slice(-MAX_HISTORY_MESSAGES),
      toolCache: state.toolCache.slice(-MAX_TOOL_CACHE),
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
