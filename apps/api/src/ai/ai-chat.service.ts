import {
  aiService,
  type IntentExtractionResult,
  type TokenUsage,
} from "./ai.service.js";
import {
  conversationStore,
  type ConversationStore,
} from "./conversation.store.js";
import type {
  IntentExtraction,
  StructuredTripIntent,
  UserIntent,
} from "./ai.schemas.js";
import { applyIntentExtraction } from "./trip-intent.reducer.js";
import { agentOrchestrator, type OrchestrationResult } from "./agent-orchestrator.js";
import type { LocationResult, TripProposal } from "@gosmart/shared";

export interface AiChatResult {
  message: string;
  intent: UserIntent;
  previousTripIntent: StructuredTripIntent;
  extraction: IntentExtraction;
  tripIntent: StructuredTripIntent;
  clarificationQuestion: string | null;
  usage: TokenUsage;
  proposal: TripProposal | null;
  orchestration: OrchestrationResult | null;
}

type ExtractIntent = (request: Parameters<typeof aiService.extractIntent>[0]) =>
  Promise<IntentExtractionResult>;

export class AiChatService {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    private readonly store: ConversationStore,
    private readonly extractIntent: ExtractIntent,
    private readonly orchestrate?: typeof agentOrchestrator.run,
  ) {}

  chat(sessionId: string, userId: string, message: string, currentLocation: LocationResult | null): Promise<AiChatResult> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve();
    const result = previous
      .catch(() => undefined)
      .then(() => this.processMessage(sessionId, userId, message, currentLocation));
    const settled = result.then(() => undefined, () => undefined);
    this.queues.set(sessionId, settled);
    void settled.finally(() => {
      if (this.queues.get(sessionId) === settled) this.queues.delete(sessionId);
    });
    return result;
  }

  private async processMessage(sessionId: string, userId: string, message: string, currentLocation: LocationResult | null): Promise<AiChatResult> {
    const previous = this.store.get(sessionId);
    const modelResult = await this.extractIntent({
      message,
      history: previous.history,
      currentTripIntent: previous.tripIntent,
    });
    const update = applyIntentExtraction(previous.tripIntent, modelResult.extraction);
    let orchestration: OrchestrationResult | null = null;
    let proposal = previous.proposal;
    let responseMessage = update.clarificationQuestion ?? modelResult.extraction.assistantMessage;
    const tripRelated = modelResult.extraction.intent === "plan_trip" || modelResult.extraction.intent === "modify_trip";
    if (tripRelated) proposal = null;
    if (tripRelated && update.clarificationQuestion === null && this.orchestrate) {
      try {
        orchestration = await this.orchestrate({
          userId, tripIntent: update.tripIntent, history: previous.history,
          previousProposal: modelResult.extraction.startsNewTrip ? null : previous.proposal,
          currentLocation,
        });
        proposal = orchestration.proposal;
        responseMessage = orchestration.clarificationQuestion ??
          (proposal ? `${orchestration.explanation} Review the proposal, then confirm or reject it.` : orchestration.explanation);
      } catch {
        responseMessage = "I couldn't create a verified trip proposal. You can continue planning manually in Directions.";
      }
    }
    const previousHistory = modelResult.extraction.startsNewTrip ? [] : previous.history;
    this.store.set(sessionId, {
      tripIntent: update.tripIntent,
      proposal,
      history: [
        ...previousHistory,
        { role: "user", content: message },
        { role: "assistant", content: responseMessage },
      ],
    });

    return {
      message: responseMessage,
      intent: modelResult.extraction.intent,
      previousTripIntent: previous.tripIntent,
      extraction: modelResult.extraction,
      tripIntent: update.tripIntent,
      clarificationQuestion: update.clarificationQuestion,
      usage: modelResult.usage,
      proposal,
      orchestration,
    };
  }
}

export const aiChatService = new AiChatService(
  conversationStore,
  (request) => aiService.extractIntent(request),
  (request) => agentOrchestrator.run(request),
);
