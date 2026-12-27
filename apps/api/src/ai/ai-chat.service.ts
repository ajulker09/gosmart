import type { AiChatResponse, LocationResult } from "@gosmart/shared";
import { z } from "zod";
import { aiService } from "./ai.service.js";
import { conversationStore, type ConversationStore, type CurrentLocationStatus } from "./conversation.store.js";
import { RequestBudget } from "./budget.js";
import { applyUpdate, chooseOption, draftSummary, invalidateRoutes, proposalChoices, setQuestion } from "./draft.js";
import { canPropose, executeTool } from "./agent-tools.js";
import type { FunctionCall, Model, ToolReply, Turn } from "./agent-contracts.js";

export { StaleChoiceError } from "./draft.js";

interface ChatRequestOptions {
  optionId?: string | undefined;
  budget?: RequestBudget;
  continuePlanning?: boolean;
  locationStatus?: CurrentLocationStatus | null;
  currentLocationCapturedAt?: string | null;
}

const ask = z.strictObject({ field: z.string().optional(), question: z.string().trim().min(1).max(500) });
const present = z.strictObject({ message: z.string().trim().max(1000).optional() });
const MAX_MODEL_CALLS = 10;
const MAX_ACTIONS = 24;

function updateGPS(turn: Turn, location: LocationResult | null, options: ChatRequestOptions) {
  const { state } = turn;
  const previous = state.gps?.location;
  const failed = options.locationStatus && options.locationStatus !== "resolved";
  if (failed) {
    state.gps = null;
    state.gpsStatus = options.locationStatus!;
  } else if (location) {
    const capturedAt = options.currentLocationCapturedAt ?? state.gps?.capturedAt ?? new Date().toISOString();
    state.gps = { location: { ...location, resultType: "gps" }, capturedAt };
    state.gpsStatus = "resolved";
  }
  if (state.gps && Date.now() - Date.parse(state.gps.capturedAt) > 300_000) {
    state.gps = null;
    state.gpsStatus = "stale";
  }
  const next = state.gps?.location;
  if (state.draft.origin?.selection === "gps" &&
      (previous?.latitude !== next?.latitude || previous?.longitude !== next?.longitude)) {
    state.draft.origin.selected = null;
    state.draft.origin.candidates = [];
    invalidateRoutes(state);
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
    turn.state.pending = { field: "origin", question: "May I use your current location?" };
    return reply(turn, turn.state.pending.question);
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
    previous.push({ call, result: await executeTool(turn, call) });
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
      if (turn.locationRequest) {
        const response = finish(turn, "");
        turn.state.pending!.gpsCallId = call.id;
        return response;
      }
    }
  }
  return finish(turn, "");
}

export class AiChatService {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(private readonly store: ConversationStore, private readonly model: Model) {}

  async chat(
    sessionId: string, userId: string, message: string, currentLocation: LocationResult | null,
    options: ChatRequestOptions = {},
  ): Promise<AiChatResponse> {
    const budget = options.budget ?? new RequestBudget();
    const previous = this.queues.get(sessionId) ?? Promise.resolve();
    const work = previous.then(async () => {
      budget.remaining();
      const state = this.store.get(sessionId);
      const turn: Turn = {
        state, userId, message, budget, attempts: new Map(),
        intent: "general_conversation", locationRequest: false,
      };
      updateGPS(turn, currentLocation, options);
      const gpsCallId = options.continuePlanning && state.history.at(-2)?.content === message
        ? state.pending?.gpsCallId : undefined;
      const continuation = Boolean(gpsCallId);
      const chosen = !continuation && chooseOption(turn, options.optionId);
      if (continuation || chosen) turn.intent = "clarification";
      if (continuation) state.pending = null;
      state.status = "planning";
      const result = chosen && state.proposal && canPropose(state)
        ? reply(turn, "Review this alternative before confirming.", true)
        : await runActions(turn, this.model, gpsCallId);
      budget.remaining();
      if (continuation) state.history.pop();
      else state.history.push({ role: "user", content: turn.message });
      state.history.push({ role: "assistant", content: result.message });
      this.store.set(sessionId, state);
      return result;
    });
    const bounded = budget.wait(work);
    const settled = bounded.then(() => undefined, () => undefined);
    this.queues.set(sessionId, settled);
    try {
      return await bounded;
    } finally {
      if (this.queues.get(sessionId) === settled) this.queues.delete(sessionId);
      if (!options.budget) budget.close();
    }
  }
}

export const aiChatService = new AiChatService(conversationStore, (turn, previous) => aiService.next(turn, previous));
