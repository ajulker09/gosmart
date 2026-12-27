import { randomUUID } from "node:crypto";
import type { AiChatResponse, ConversationTurnResponse, LocationResult } from "@gosmart/shared";
import { z } from "zod";
import { aiService } from "./ai.service.js";
import { userIntentSchema } from "./ai.schemas.js";
import {
  clarificationOptionSchema, ConversationConflictError, conversationStore, tripProposalSchema,
  type ConversationStore, type CurrentLocationStatus, type LoadedConversation, type NewConversationMessage,
} from "./conversation.store.js";
import { autoTitle } from "./conversation-title.js";
import { RequestBudget } from "./budget.js";
import { applyUpdate, chooseOption, draftSummary, invalidateEvidence, proposalChoices, setQuestion } from "./draft.js";
import { canPropose, executeTool, revalidateEvidence } from "./agent-tools.js";
import type { FunctionCall, Model, ToolReply, Turn } from "./agent-contracts.js";

export { StaleChoiceError } from "./draft.js";

interface ChatRequestOptions {
  optionId?: string | undefined;
  budget?: RequestBudget;
  continuePlanning?: boolean;
  locationStatus?: CurrentLocationStatus | null;
  currentLocationCapturedAt?: string | null;
  expectedRevision?: number;
  requestId?: string;
  /** Snapshot already authorized by `prepare`. */
  prepared?: LoadedConversation;
}

const responseSchema = z.looseObject({
  message: z.string().trim().min(1),
  intent: userIntentSchema,
  tripIntent: z.unknown(),
  clarificationQuestion: z.string().nullable(),
  proposal: tripProposalSchema.nullable(),
  options: z.array(clarificationOptionSchema).optional(),
  locationRequest: z.object({ purpose: z.literal("origin") }).nullable(),
  destinationQuery: z.string().optional(),
});

const ask = z.strictObject({ field: z.string().optional(), question: z.string().trim().min(1).max(500) });
const present = z.strictObject({ message: z.string().trim().max(1000).optional() });
const MAX_MODEL_CALLS = 10;
const MAX_ACTIONS = 24;
const GPS_CONSENT_QUESTION = "Can I use your current location?";
const affirmative = /^(?:yes(?:,? please)?|please do|sure(?:,? go ahead)?|okay(?:,? use it)?|ok(?:ay)?|go ahead|do it|use it|you can)[.!\s]*$/i;
const negative = /^(?:no|no thanks|don['’]?t|do not|not now|use an address)[.!\s]*$/i;

function updateGPS(turn: Turn, location: LocationResult | null, options: ChatRequestOptions) {
  const { state } = turn;
  const origin = state.draft.origin?.selection === "gps" ? state.draft.origin : null;
  const previous = state.gps?.location ?? origin?.selected ?? null;
  const failed = options.locationStatus && options.locationStatus !== "resolved";
  if (failed) {
    state.gps = null;
    state.gpsStatus = options.locationStatus!;
  } else if (location) {
    const supplied = options.currentLocationCapturedAt ? Date.parse(options.currentLocationCapturedAt) : Date.now();
    // Tolerate a small amount of client clock skew.
    const capturedAt = new Date(supplied > Date.now() && supplied - Date.now() <= 60_000 ? Date.now() : supplied).toISOString();
    state.gps = { location: { ...location, resultType: "gps" }, capturedAt };
    state.gpsStatus = "resolved";
  }
  if (state.gps && Date.now() - Date.parse(state.gps.capturedAt) > 300_000) {
    state.gps = null;
    state.gpsStatus = "stale";
  }
  if (!origin) return;
  const next = state.gps?.location;
  if (previous && next && previous.latitude === next.latitude && previous.longitude === next.longitude) {
    state.gps!.location = { ...next, id: previous.id };
    return;
  }
  if (previous || next) {
    origin.selected = null;
    origin.candidates = [];
    invalidateEvidence(state);
  }
}

function reply(turn: Turn, message: string, showProposal = false): AiChatResponse {
  const { state } = turn;
  const proposal = showProposal ? state.proposal : null;
  if (!proposal) {
    state.proposal = null;
    state.alternatives = [];
  }
  if (proposal) {
    state.pending = null;
    proposalChoices(turn);
    state.status = "proposed";
    const conflict = proposal.conflicts?.[0]?.explanation;
    if (conflict) message = conflict;
  } else {
    state.status = state.pending ? "clarifying" : "idle";
  }
  const question = state.pending?.question ?? null;
  return {
    intent: turn.intent, message, tripIntent: draftSummary(state), proposal,
    options: state.choices.map(choice => choice.option),
    locationRequest: turn.locationRequest ? { purpose: "origin" } : null,
    clarificationQuestion: turn.locationRequest ? null : question,
    ...(state.draft.destination && !proposal && !turn.locationRequest
      ? { destinationQuery: state.draft.destination.query } : {}),
  };
}

function unresolved(turn: Turn) {
  const { draft } = turn.state;
  return [draft.origin, draft.destination, ...draft.stops].find(p => p && !p.selected && p.candidates.length);
}

function finish(turn: Turn, text: string): AiChatResponse {
  if (turn.locationRequest) {
    return reply(turn, text || "Requesting your location from the browser.");
  }
  const place = unresolved(turn);
  if (place && turn.intent !== "general_conversation") {
    const question = text || `Which ${place.query} would you prefer?`;
    setQuestion(turn, place.id, question);
    return reply(turn, question);
  }
  if (turn.intent !== "general_conversation" && canPropose(turn.state)) {
    return reply(turn, text || "Here is your route for review.", true);
  }
  return reply(turn, text || "I couldn't finish this route. Try again or use Directions.");
}

async function runActions(turn: Turn, model: Model, gpsCallId?: string): Promise<AiChatResponse> {
  let previous: { call: FunctionCall; result: ToolReply }[] = [];
  if (gpsCallId) {
    const call = { id: gpsCallId, name: "get_current_location", args: {} };
    const result = await executeTool(turn, call);
    previous.push({ call, result });
    if (!result.ok && ["denied", "timeout", "unavailable"].includes(turn.state.gpsStatus)) {
      setQuestion(turn, "origin", "What starting address should I use?");
      return reply(turn, turn.state.pending!.question);
    }
    if (turn.locationRequest) return finish(turn, "");
  }
  let actions = 0;
  const seen = new Set<string>();
  for (let round = 0; round < MAX_MODEL_CALLS; round++) {
    turn.budget.remaining();
    const step = await model(turn, previous);
    turn.budget.remaining();
    if (!step.calls.length) return finish(turn, step.text);
    actions += step.calls.length;
    if (actions > MAX_ACTIONS) break;
    previous = [];
    for (let i = 0; i < step.calls.length; i++) {
      const call = step.calls[i]!;
      const key = JSON.stringify([call.name, call.args, draftSummary(turn.state), turn.state.route?.distanceMeters, turn.state.revision]);
      if (seen.has(key)) {
        previous.push({ call, result: { ok: false, error: "Already completed. Use the current state or ask a question." } });
        continue;
      }
      if (call.name === "ask_user") {
        const parsed = ask.safeParse(call.args);
        if (parsed.success) {
          const { field, question } = parsed.data;
          setQuestion(turn, field ?? unresolved(turn)?.id ?? null, question);
          return reply(turn, question);
        }
        previous.push({ call, result: { ok: false, error: "Provide a question and optional field ID." } });
        continue;
      }
      if (call.name === "present_trip") {
        const parsed = present.safeParse(call.args);
        if (parsed.success && canPropose(turn.state)) {
          return reply(turn, parsed.data.message || "Here is your route for review.", true);
        }
        previous.push({ call, result: { ok: false, error: "A verified, evaluated route is required." } });
        continue;
      }
      if (call.name === "update_trip") {
        const hadTrip = !!turn.state.draft.destination;
        const result = applyUpdate(turn, call.args);
        if (result.ok) {
          seen.add(key);
          if (turn.intent === "general_conversation") turn.intent = hadTrip ? "modify_trip" : "plan_trip";
        }
        previous.push({ call, result });
        continue;
      }
      const batch = [call];
      if (call.name === "geocode_place") {
        while (batch.length < 3 && step.calls[i + 1]?.name === "geocode_place") {
          const next = step.calls[i + 1]!;
          if (batch.some(item => JSON.stringify(item.args) === JSON.stringify(next.args))) break;
          batch.push(next);
          i++;
        }
      }
      const results = await Promise.all(batch.map(item => executeTool(turn, item)));
      turn.budget.remaining();
      results.forEach((result, index) => previous.push({ call: batch[index]!, result }));
      const gpsCall = batch.find(item => item.name === "get_current_location");
      if (gpsCall && turn.state.gpsStatus === "requested") {
        turn.state.pending = { field: "origin", question: GPS_CONSENT_QUESTION, gpsCallId: gpsCall.id };
        return reply(turn, GPS_CONSENT_QUESTION);
      }
    }
  }
  return finish(turn, "");
}

export class AiChatService {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(private readonly store: ConversationStore, private readonly model: Model) {}

  /** Authorize access and reject stale or repeated requests before any model work. */
  async prepare(
    userId: string, conversationId: string, expectedRevision?: number, requestId?: string,
  ): Promise<LoadedConversation> {
    const loaded = await this.store.load(userId, conversationId);
    if (expectedRevision !== undefined && loaded.revision !== expectedRevision) throw new ConversationConflictError();
    if (requestId !== undefined && await this.store.hasRequest(userId, conversationId, requestId)) {
      throw new ConversationConflictError();
    }
    return loaded;
  }

  async chat(
    conversationId: string, userId: string, message: string, currentLocation: LocationResult | null,
    options: ChatRequestOptions = {},
  ): Promise<ConversationTurnResponse> {
    const budget = options.budget ?? new RequestBudget();
    const queueKey = `${userId}:${conversationId}`;
    const previous = this.queues.get(queueKey) ?? Promise.resolve();
    const work = previous.then(async () => {
      budget.remaining();
      const { state, revision } = options.prepared
        ?? await this.prepare(userId, conversationId, options.expectedRevision, options.requestId);
      budget.remaining();
      const turn: Turn = {
        state, userId, message, budget, attempts: new Map(),
        intent: "general_conversation", locationRequest: false,
      };
      updateGPS(turn, currentLocation, options);
      revalidateEvidence(state);
      const gpsCallId = options.continuePlanning && state.history.at(-2)?.content === message
        ? state.pending?.gpsCallId : undefined;
      const continuation = Boolean(gpsCallId);
      const awaitingGpsConsent = !continuation && Boolean(state.pending?.gpsCallId);
      const consentGranted = awaitingGpsConsent && affirmative.test(message.trim());
      const consentDeclined = awaitingGpsConsent && negative.test(message.trim());
      const chosen = !continuation && chooseOption(turn, options.optionId);
      if (continuation || chosen || consentGranted || consentDeclined) turn.intent = "clarification";
      if (continuation) state.pending = null;
      state.status = "planning";
      let result: AiChatResponse;
      if (consentGranted) {
        turn.locationRequest = true;
        result = reply(turn, "Requesting your location from the browser.");
      } else if (consentDeclined) {
        state.gpsStatus = "denied";
        state.pending = { field: "origin", question: "What starting address should I use?" };
        result = reply(turn, state.pending.question);
      } else result = chosen && state.proposal && canPropose(state)
        ? reply(turn, "Review this alternative before confirming.", true)
        : await runActions(turn, this.model, gpsCallId);
      budget.remaining();
      responseSchema.parse(result);
      const assistant: NewConversationMessage = {
        role: "assistant",
        content: result.message,
        metadata: {
          intent: result.intent,
          clarificationQuestion: result.clarificationQuestion,
          ...(result.proposal
            ? { proposalId: result.proposal.proposalId, proposalRevision: result.proposal.revision } : {}),
          options: result.options ?? [],
        },
      };
      const messages: NewConversationMessage[] = continuation
        ? [assistant] : [{ role: "user", content: turn.message }, assistant];
      return { state, revision, result, messages, continuation, title: autoTitle(state, turn.message) };
    });
    const completed = (async (): Promise<ConversationTurnResponse> => {
      const planned = await budget.wait(work);
      budget.remaining();
      // The commit checks the budget inside its transaction. Once it succeeds,
      // the stored turn is reported even if the deadline passes afterwards.
      const committed = await this.store.commit(userId, conversationId, planned.revision, planned.state, {
        requestId: options.requestId ?? randomUUID(),
        messages: planned.messages,
        replaceLastAssistant: planned.continuation,
        autoTitle: planned.title,
        assertActive: () => { budget.remaining(); },
      });
      return { ...planned.result, ...committed };
    })();
    const settled = completed.then(() => undefined, () => undefined);
    this.queues.set(queueKey, settled);
    try {
      return await completed;
    } finally {
      if (this.queues.get(queueKey) === settled) this.queues.delete(queueKey);
      if (!options.budget) budget.close();
    }
  }
}

export const aiChatService = new AiChatService(conversationStore, (turn, previous) => aiService.next(turn, previous));
