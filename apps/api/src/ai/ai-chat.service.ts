import {
  aiService,
  type IntentExtractionResult,
  type TokenUsage,
} from "./ai.service.js";
import {
  conversationStore,
  type ConversationStore,
  type CurrentLocationStatus,
} from "./conversation.store.js";
import type {
  IntentExtraction,
  StructuredTripIntent,
  UserIntent,
} from "./ai.schemas.js";
import { applyIntentExtraction } from "./trip-intent.reducer.js";
import { agentOrchestrator, type OrchestrationResult } from "./agent-orchestrator.js";
import {
  isCurrentLocationQuery,
  matchStoredCandidate,
} from "./location-resolution.js";
import type { LocationResult, TripProposal } from "@gosmart/shared";

export interface ChatRequestOptions {
  continuePlanning?: boolean;
  locationStatus?: CurrentLocationStatus | null;
  currentLocationCapturedAt?: string | null;
}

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
  locationRequest: { purpose: "origin" } | null;
  previousState: ReturnType<ConversationStore["get"]>;
  updatedState: ReturnType<ConversationStore["get"]>;
}

type ExtractIntent = (request: Parameters<typeof aiService.extractIntent>[0]) =>
  Promise<IntentExtractionResult>;

function sameLocationQuery(stored: string, next: string | null | undefined): boolean {
  if (!next) return false;
  const left = stored.trim().toLocaleLowerCase();
  const right = next.trim().toLocaleLowerCase();
  return Boolean(left) && Boolean(right) && (left === right || left.includes(right) || right.includes(left));
}

function invalidateLocations(
  previous: ReturnType<ConversationStore["get"]>,
  nextIntent: StructuredTripIntent,
  startsNewTrip: boolean,
): ReturnType<ConversationStore["get"]>["locations"] {
  if (startsNewTrip) return [];
  const kept = previous.locations.filter((location) => {
    if (location.field === "origin") {
      return sameLocationQuery(location.query, nextIntent.origin?.text) ||
        (location.selected?.resultType === "gps" && (!nextIntent.origin || isCurrentLocationQuery(nextIntent.origin.text)));
    }
    if (location.field === "destination") {
      return sameLocationQuery(location.query, nextIntent.destination?.text);
    }
    return false;
  });
  const unusedWaypoints = previous.locations.filter((location) => location.field.startsWith("waypoint:"));
  nextIntent.waypoints.forEach((waypoint, index) => {
    const matchIndex = unusedWaypoints.findIndex((location) => sameLocationQuery(location.query, waypoint.location.text));
    if (matchIndex < 0) return;
    const [matched] = unusedWaypoints.splice(matchIndex, 1);
    if (matched) kept.push({ ...matched, field: `waypoint:${index}` });
  });
  return kept;
}

function affectedToolCache(
  cache: ReturnType<ConversationStore["get"]>["toolCache"],
  locationsChanged: boolean,
): ReturnType<ConversationStore["get"]>["toolCache"] {
  if (!locationsChanged) return cache;
  return cache.filter((entry) => entry.name !== "compute_route");
}

function tripRelated(intent: UserIntent): boolean {
  return intent === "plan_trip" || intent === "modify_trip" || intent === "clarification";
}

function stabilizeClarificationExtraction(
  previous: ReturnType<ConversationStore["get"]>,
  extraction: IntentExtraction,
  message: string,
): IntentExtraction {
  const pending = previous.pendingClarification;
  if (!pending || pending.kind !== "location_choice" || !pending.field) return extraction;
  const stored = previous.locations.find((location) => location.field === pending.field);
  if (!stored || stored.status !== "ambiguous" || stored.candidates.length === 0) return extraction;

  const next = structuredClone(extraction);
  next.startsNewTrip = false;
  const matched = matchStoredCandidate(stored.candidates, next.candidateSelection, message);
  if (matched === null) return next;

  if (pending.field === "origin") next.originChange = { operation: "preserve", location: null };
  if (pending.field === "destination") next.destinationChange = { operation: "preserve", location: null };
  next.answersPendingClarification = true;
  if (matched !== "delegate" && matched !== "closest") {
    next.candidateSelection = {
      field: pending.field === "origin" || pending.field === "destination" ? pending.field : "waypoint",
      strategy: "choose",
      candidateNumber: matched.rank,
      selectionText: matched.location.addressLine1 ?? matched.location.name ?? matched.location.label,
    };
  }
  return next;
}

export class AiChatService {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    private readonly store: ConversationStore,
    private readonly extractIntent: ExtractIntent,
    private readonly orchestrate?: typeof agentOrchestrator.run,
  ) {}

  chat(
    sessionId: string,
    userId: string,
    message: string,
    currentLocation: LocationResult | null,
    options: ChatRequestOptions = {},
  ): Promise<AiChatResult> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve();
    const result = previous
      .catch(() => undefined)
      .then(() => this.processMessage(sessionId, userId, message, currentLocation, options));
    const settled = result.then(() => undefined, () => undefined);
    this.queues.set(sessionId, settled);
    void settled.finally(() => {
      if (this.queues.get(sessionId) === settled) this.queues.delete(sessionId);
    });
    return result;
  }

  private async processMessage(
    sessionId: string,
    userId: string,
    message: string,
    currentLocation: LocationResult | null,
    options: ChatRequestOptions,
  ): Promise<AiChatResult> {
    const previous = this.store.get(sessionId);
    const continuing = Boolean(options.continuePlanning && previous.pendingResumeMessage === message);
    const modelResult = continuing && previous.lastExtraction
      ? { extraction: previous.lastExtraction, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
      : await this.extractIntent({
          message,
          history: previous.history,
          currentTripIntent: previous.tripIntent,
          pendingClarification: previous.pendingClarification,
          resolvedLocations: previous.locations.map((location) => ({
            field: location.field,
            query: location.query,
            status: location.status,
            candidates: location.candidates.map((candidate) => ({
              candidateId: candidate.candidateId,
              rank: candidate.rank,
              name: candidate.location.name ?? candidate.location.label,
              label: candidate.location.label,
            })),
            selected: location.selected
              ? { name: location.selected.name ?? location.selected.label, label: location.selected.label }
              : null,
          })),
          currentLocationAvailable: Boolean(currentLocation ?? previous.currentLocation),
        });

    const extraction = continuing
      ? modelResult.extraction
      : stabilizeClarificationExtraction(previous, modelResult.extraction, message);
    const update = continuing
      ? { tripIntent: previous.tripIntent, clarificationQuestion: previous.pendingClarification?.question ?? null }
      : applyIntentExtraction(previous.tripIntent, extraction, previous.locations);

    let locations = continuing
      ? previous.locations
      : invalidateLocations(previous, update.tripIntent, extraction.startsNewTrip);
    const locationsChanged = JSON.stringify(locations) !== JSON.stringify(previous.locations);
    let proposal = previous.proposal;
    let responseMessage = extraction.assistantMessage;
    let clarificationQuestion = update.clarificationQuestion;
    let orchestration: OrchestrationResult | null = null;
    let locationRequest: { purpose: "origin" } | null = null;
    const related = tripRelated(extraction.intent) ||
      (Boolean(previous.pendingClarification) &&
        extraction.intent !== "general_conversation" &&
        extraction.intent !== "unsupported_request");

    if (related && extraction.startsNewTrip) proposal = null;

    const workingState = {
      ...previous,
      tripIntent: update.tripIntent,
      locations,
      proposal: extraction.startsNewTrip ? null : previous.proposal,
      toolCache: affectedToolCache(previous.toolCache, locationsChanged || extraction.startsNewTrip),
      pendingClarification: extraction.startsNewTrip ? null : previous.pendingClarification,
      lastExtraction: extraction,
    };

    if (related && this.orchestrate) {
      try {
        orchestration = await this.orchestrate({
          userId,
          message,
          tripIntent: update.tripIntent,
          extraction,
          state: workingState,
          currentLocation,
          currentLocationCapturedAt: options.currentLocationCapturedAt ?? null,
          locationStatus: options.locationStatus ?? (currentLocation ? "resolved" : null),
        });
        const tripChanged = JSON.stringify(update.tripIntent) !== JSON.stringify(previous.tripIntent);
        proposal = orchestration.proposal ?? (
          extraction.startsNewTrip || orchestration.clarificationQuestion || tripChanged
            ? null
            : previous.proposal
        );
        locationRequest = orchestration.locationRequest;
        clarificationQuestion = orchestration.clarificationQuestion;
        locations = orchestration.locations;
        responseMessage = orchestration.proposal
          ? orchestration.proposal.feasibility === "infeasible"
            ? `${orchestration.explanation} ${(orchestration.proposal.conflicts ?? []).flatMap((conflict) => conflict.alternatives).slice(0, 2).join(" ")}`.trim()
            : orchestration.proposal.requiresUnknownAcknowledgement
              ? `${orchestration.explanation} Some required constraints could not be verified. Acknowledge that before confirming, or change the trip.`
              : `${orchestration.explanation} Confirm or reject it when you're ready.`
          : orchestration.explanation;
        if (orchestration.proposal?.feasibility === "infeasible") {
          clarificationQuestion = orchestration.explanation;
        }
        if (orchestration.assumptions.length > 0 && orchestration.proposal) {
          responseMessage = `${orchestration.assumptions.join(" ")} ${responseMessage}`;
        }
      } catch {
        responseMessage = "I couldn't create a verified trip proposal. You can continue planning manually in Directions.";
        clarificationQuestion = null;
      }
    } else if (related && !this.orchestrate) {
      const originMissing = update.tripIntent.origin === null;
      const destinationPresent = update.tripIntent.destination !== null;
      if (originMissing && destinationPresent && !currentLocation && previous.currentLocationStatus !== "denied") {
        locationRequest = { purpose: "origin" };
        responseMessage = "I need your current location to start from where you are.";
        clarificationQuestion = null;
      } else if (originMissing && destinationPresent && (options.locationStatus === "denied" || options.locationStatus === "unavailable" || options.locationStatus === "timeout")) {
        clarificationQuestion = "I couldn't access your current location. Where should I start?";
        responseMessage = clarificationQuestion;
      } else {
        responseMessage = update.clarificationQuestion ?? extraction.assistantMessage;
      }
    }

    const previousHistory = extraction.startsNewTrip && !continuing ? [] : previous.history;
    const history = continuing
      ? [
          ...(previousHistory.at(-1)?.role === "assistant"
            ? previousHistory.slice(0, -1)
            : previousHistory),
          { role: "assistant" as const, content: responseMessage },
        ]
      : [
          ...previousHistory,
          { role: "user" as const, content: message },
          { role: "assistant" as const, content: responseMessage },
        ];

    const updatedState = {
      tripIntent: update.tripIntent,
      proposal,
      history,
      locations,
      pendingClarification: orchestration?.pendingClarification ?? (locationRequest
        ? {
            kind: "current_location" as const,
            field: "origin" as const,
            question: responseMessage,
            askedCount: 1,
            key: "current_location:origin",
          }
        : clarificationQuestion
          ? previous.pendingClarification
          : null),
      currentLocation: orchestration?.currentLocation ?? currentLocation ?? previous.currentLocation,
      currentLocationStatus: orchestration?.currentLocationStatus ??
        options.locationStatus ??
        previous.currentLocationStatus,
      currentLocationCapturedAt: orchestration?.currentLocationCapturedAt ??
        options.currentLocationCapturedAt ??
        previous.currentLocationCapturedAt,
      pendingResumeMessage: locationRequest ? message : null,
      toolCache: orchestration?.toolCache ?? workingState.toolCache,
      lastClarificationKey: orchestration?.lastClarificationKey ?? previous.lastClarificationKey,
      lastExtraction: extraction,
    };
    this.store.set(sessionId, updatedState);

    return {
      message: responseMessage,
      intent: modelResult.extraction.intent,
      previousTripIntent: previous.tripIntent,
      extraction: modelResult.extraction,
      tripIntent: update.tripIntent,
      clarificationQuestion,
      usage: {
        inputTokens: modelResult.usage.inputTokens + (orchestration?.usage.inputTokens ?? 0),
        outputTokens: modelResult.usage.outputTokens + (orchestration?.usage.outputTokens ?? 0),
        totalTokens: modelResult.usage.totalTokens + (orchestration?.usage.totalTokens ?? 0),
      },
      proposal,
      orchestration,
      locationRequest,
      previousState: previous,
      updatedState: this.store.get(sessionId),
    };
  }
}

export const aiChatService = new AiChatService(
  conversationStore,
  (request) => aiService.extractIntent(request),
  (request) => agentOrchestrator.run(request),
);
