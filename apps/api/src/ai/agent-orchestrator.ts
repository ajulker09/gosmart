import type { LocationResult, TripProposal } from "@gosmart/shared";
import type { IntentExtraction, StructuredTripIntent } from "./ai.schemas.js";
import type { ConversationState } from "./conversation.store.js";
import type { CurrentLocationStatus } from "./conversation.store.js";
import {
  PlanningLimitError,
  PlanningTimeoutError,
  tripPlanner,
  type PlannerTrace,
} from "./trip-planner.js";

export interface ToolTrace {
  tool: string;
  arguments: unknown;
  result: PlannerTrace["result"];
  durationMs: number;
  reused?: boolean;
}

export interface OrchestrationResult {
  proposal: TripProposal | null;
  clarificationQuestion: string | null;
  explanation: string;
  plan: Array<{ tool: string; arguments: unknown }>;
  traces: ToolTrace[];
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  locationRequest: { purpose: "origin" } | null;
  locations: ConversationState["locations"];
  pendingClarification: ConversationState["pendingClarification"];
  currentLocation: LocationResult | null;
  currentLocationStatus: CurrentLocationStatus;
  currentLocationCapturedAt: string | null;
  toolCache: ConversationState["toolCache"];
  lastClarificationKey: string | null;
  assumptions: string[];
}

export interface OrchestrationRequest {
  userId: string;
  message: string;
  tripIntent: StructuredTripIntent;
  extraction: IntentExtraction;
  state: ConversationState;
  currentLocation: LocationResult | null;
  currentLocationCapturedAt: string | null;
  locationStatus: CurrentLocationStatus | null;
}

export class AgentOrchestrator {
  async run(request: OrchestrationRequest): Promise<OrchestrationResult> {
    const planned = await tripPlanner.plan({
      userId: request.userId,
      message: request.message,
      tripIntent: request.tripIntent,
      extraction: request.extraction,
      state: request.state,
      currentLocation: request.currentLocation,
      currentLocationCapturedAt: request.currentLocationCapturedAt,
      locationStatus: request.locationStatus,
    });
    return {
      proposal: planned.proposal,
      clarificationQuestion: planned.clarificationQuestion,
      explanation: planned.explanation,
      plan: planned.plan,
      traces: planned.traces,
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      locationRequest: planned.locationRequest,
      locations: planned.locations,
      pendingClarification: planned.pendingClarification,
      currentLocation: planned.currentLocation,
      currentLocationStatus: planned.currentLocationStatus,
      currentLocationCapturedAt: planned.currentLocationCapturedAt,
      toolCache: planned.toolCache,
      lastClarificationKey: planned.lastClarificationKey,
      assumptions: planned.assumptions,
    };
  }
}

export class OrchestrationTimeoutError extends PlanningTimeoutError {}
export class OrchestrationLimitError extends PlanningLimitError {}
export const agentOrchestrator = new AgentOrchestrator();
