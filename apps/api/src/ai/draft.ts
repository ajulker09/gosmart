import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { TripProposal } from "@gosmart/shared";
import type { ConversationState, DraftPlace, ToolReply, TripDraft, Turn } from "./agent-contracts.js";
import { constraintStrengthSchema, constraintTypeSchema, structuredConstraintSchema } from "./ai.schemas.js";
import { getClock } from "./clock.js";
import { constraintFromPreference, parseDurationSeconds } from "./constraint-parser.js";
import { createEmptyConversationState } from "./conversation.store.js";
import { displayName, isCurrentLocationQuery, normalizeText, pickDelegatedCandidate } from "./location-resolution.js";
import { formatZonedClock } from "./time-math.js";

const fieldSchema = z.string().trim().min(1).max(80);
const editSchema = z.strictObject({
  action: z.enum(["set", "add", "remove", "move", "select", "duration", "policy"]),
  field: fieldSchema,
  query: z.string().trim().min(1).max(300).optional(),
  selection: z.enum(["named", "ask", "nearest", "fastest", "delegate", "along_route", "gps"]).optional(),
  minutes: z.number().int().min(0).max(10_080).optional(),
  after: fieldSchema.optional(),
  candidate: z.number().int().min(1).max(10).optional(),
});

const constraintSchema = z.strictObject({
  action: z.enum(["set", "remove", "relax"]),
  type: constraintTypeSchema,
  wording: z.string().trim().min(1).max(500),
  strength: constraintStrengthSchema.optional(),
  target: fieldSchema.optional(),
});

export const updateSchema = z.strictObject({
  newTrip: z.boolean().optional(),
  edits: z.array(editSchema).max(20),
  constraints: z.array(constraintSchema).max(40).optional(),
  allowReorder: z.boolean().optional(),
});

type Edit = z.infer<typeof editSchema>;
type ConstraintEdit = z.infer<typeof constraintSchema>;
type Choice = ConversationState["choices"][number];

export class StaleChoiceError extends Error {}

function placeFor(draft: TripDraft, field: string): DraftPlace | null {
  if (field === "origin" || field === "destination") return draft[field];
  return draft.stops.find(stop => stop.id === field) ?? null;
}

export function draftSummary(state: ConversationState) {
  function summarize(place: DraftPlace | null) {
    if (!place) return null;
    return {
      id: place.id, query: place.query, selection: place.selection, minutes: place.minutes,
      selected: place.selected?.label ?? null,
      candidates: place.candidates.map((item, index) => ({
        number: index + 1, label: item.location.label, distanceMeters: item.distanceMeters,
      })),
    };
  }
  const { draft } = state;
  return {
    origin: summarize(draft.origin),
    destination: summarize(draft.destination),
    stops: draft.stops.map(summarize),
    constraints: draft.constraints.map(({ type, target, wording, strength }) => ({ type, target, wording, strength })),
    allowReorder: draft.allowReorder,
  };
}

export function invalidateRoutes(state: ConversationState): void {
  state.route = null;
  state.baseline = null;
  state.candidateRoutes = [];
  state.proposal = null;
  state.alternatives = [];
  state.choices = [];
}

export function isProposalChoice(choice: Choice): boolean {
  return choice.option.kind === "route" || choice.option.kind === "conflict";
}

/** Drop route evidence while keeping the draft and any pending clarification. */
export function invalidateEvidence(state: ConversationState): void {
  const choices = state.choices.filter(choice => !isProposalChoice(choice));
  invalidateRoutes(state);
  state.choices = choices;
}

function mentions(message: string, text: string): boolean {
  const value = normalizeText(text);
  return value.length > 0 && ` ${normalizeText(message)} `.includes(` ${value} `);
}

const removal = /\b(remove|drop|skip|delete|forget|cancel|clear|omit|ignore|discard|without|no longer|don['’]?t need|get rid of|take out)\b/i;
const revision = /\b(change|replace|switch|instead|move|make|update|set|adjust|correct|actually|rather|back to)\b/i;
const affirmative = /^(?:yes(?:,? please)?|please do|sure(?:,? go ahead)?|okay|ok|go ahead|do it|that(?:'s| is) right|correct|confirmed)[.!\s]*$/i;

const negated = /\b(don['’]?t|do not|never|avoid|no)\s+(?:\w+\s+){0,2}(remove|drop|skip|clear|delete|reset|start|change|replace|relax|reorder|move)\b/i;
const policies = {
  nearest: /\b(nearest|closest|shortest distance)\b/i,
  delegate: /\b(you choose|you pick|choose for me|pick for me|any|either|surprise me|whatever|best match|no preference)\b/i,
  fastest: /\b(fastest|quickest|shortest drive|least time)\b/i,
  along_route: /\b(along|on the way|en route|on my way|detour|on the route)\b/i,
};

function editPlace(draft: TripDraft, edit: Edit, message: string, approvedField: string | null): string | null {
  const { field, action, minutes, after, candidate } = edit;
  const place = placeFor(draft, field);
  const endpoint = field === "origin" || field === "destination";
  const adding = action === "add";
  if (adding ? field !== "stop" : !place && !(endpoint && action === "set")) return "Unknown field. Use a current stop ID.";
  if (edit.selection === "gps" && field !== "origin") return "GPS is only supported for the origin.";
  const approved = approvedField === field && affirmative.test(message.trim());
  if (edit.selection && edit.selection in policies && edit.selection !== place?.selection && !approved
      && !policies[edit.selection as keyof typeof policies].test(message)) {
    return "Ask the user to select a place or authorize a selection policy.";
  }
  if (minutes !== undefined && endpoint) return "Only stops can have a duration.";
  if (after !== undefined && !adding && action !== "move") return "Use after only when adding or moving a stop.";
  if (candidate !== undefined && action !== "select") return "Use candidate only when selecting a stored place.";
  if (edit.query !== undefined && !adding && action !== "set") return "Use query only when adding or setting a place.";
  if (edit.selection !== undefined && !adding && action !== "set" && action !== "policy") return "Unexpected selection policy.";
  if (minutes !== undefined && !adding && action !== "set" && action !== "duration") return "Unexpected duration.";

  if (action === "remove" && place) {
    const named = mentions(message, place.query) || mentions(message, place.selected?.name ?? "");
    const role = endpoint ? field : "stop";
    if (!approved && (negated.test(message) || !removal.test(message) || (!named && !mentions(message, role)))) {
      return "Ask the user which place to remove.";
    }
    if (endpoint) draft[field] = null;
    else draft.stops = draft.stops.filter(stop => stop.id !== field);
    draft.constraints = draft.constraints.filter(item => item.target !== field);
    return null;
  }
  if (action === "move" && place) {
    if (endpoint || after === field) return "Move a stop relative to another stop.";
    if (negated.test(message) || !/\b(move|reorder|before|after|first|last|swap|switch|order|then)\b/i.test(message)) return "Ask before changing the stop order.";
    draft.stops = draft.stops.filter(stop => stop.id !== field);
    const index = after ? draft.stops.findIndex(stop => stop.id === after) : -1;
    if (after && index < 0) return "Unknown preceding stop.";
    draft.stops.splice(index + 1, 0, place);
    return null;
  }
  if (place && place.minutes !== null && minutes !== undefined && minutes !== place.minutes
      && (negated.test(message) || parseDurationSeconds(message) !== minutes * 60)) {
    return "Ask before changing the requested duration.";
  }
  if (action === "duration" && place) {
    if (minutes === undefined) return "Include the stop duration in minutes.";
    place.minutes = minutes;
    return null;
  }
  if (action === "select" && place) {
    const selected = candidate && place.candidates[candidate - 1];
    if (!selected) return "Choose a current candidate number.";
    const index = choiceIndex(normalizeText(message));
    const matches = place.candidates.filter(({ location }) =>
      [location.label, location.name, location.addressLine1].some(value => value && mentions(message, value)));
    if (index !== undefined ? selected !== place.candidates[index] : matches.length !== 1 || selected !== matches[0]) {
      return "Ask the user which candidate to select.";
    }
    place.selected = selected.location;
    place.selection = "named";
    return null;
  }
  if (place && (action === "policy" || action === "set" && edit.query === place.query && edit.selection)) {
    if (!edit.selection) return "Include a selection policy.";
    if (place.selection !== edit.selection) {
      place.selection = edit.selection;
      place.selected = null;
      if (edit.selection === "delegate" || edit.selection === "nearest" && place.candidates.every(item => item.distanceMeters !== null)) {
        place.selected = pickDelegatedCandidate(place.candidates, edit.selection === "nearest" ? "closest" : "delegate")?.location ?? null;
      }
    }
    if (minutes !== undefined) place.minutes = minutes;
    return null;
  }
  if (!adding && action !== "set") return "Invalid edit.";
  const query = edit.query?.replace(/^(?:the )?(?:nearest|closest|nearby)\s+/i, "")
    .replace(/\s+(?:on (?:the|my) way|along (?:the|my) route|near me|nearby)$/i, "")
    ?? (edit.selection === "gps" ? "current location" : null);
  if (!query) return "Include a place query.";
  if (place && query !== place.query && !approved && (negated.test(message) || !mentions(message, query) && !revision.test(message))) {
    return "Ask before replacing this place.";
  }
  const selection = edit.selection ?? (place?.query === query ? place.selection : "named");
  const samePlace = place?.query === query && place.selection === selection;
  const next: DraftPlace = {
    id: place?.id ?? (adding ? randomUUID() : field),
    query, selection,
    minutes: minutes ?? place?.minutes ?? null,
    candidates: samePlace ? place.candidates : [],
    selected: samePlace ? place.selected : null,
  };
  if (adding) {
    if (draft.stops.length >= 10) return "A trip can have at most ten stops.";
    const index = after ? draft.stops.findIndex(stop => stop.id === after) : draft.stops.length - 1;
    if (after && index < 0) return "Unknown preceding stop.";
    draft.stops.splice(index + 1, 0, next);
  } else if (endpoint) {
    draft[field] = next;
  } else {
    draft.stops = draft.stops.map(stop => stop.id === field ? next : stop);
  }
  return null;
}

function editConstraint(draft: TripDraft, edit: ConstraintEdit, message: string): string | null {
  const { type, action, wording, strength } = edit;
  const target = edit.target ?? null;
  if (target && !placeFor(draft, target)) return "Use a current field ID for the constraint target.";
  if (["required_stop", "required_stop_duration", "required_stop_order", "prefer_stop_duration"].includes(type)) {
    return "Use stop edits, minutes and allowReorder to change stop requirements.";
  }
  const current = draft.constraints.find(item => item.type === type && item.target === target);
  if (action !== "set") {
    if (!current) return "No matching requirement.";
    const requested = action === "remove" ? removal.test(message) : /\b(relax|soften|optional|prefer|flexible|less strict)\b/i.test(message);
    if (negated.test(message) || !requested || !mentions(message, current.wording)) {
      return "Ask the user to confirm the specific requirement change.";
    }
    if (action === "remove") draft.constraints = draft.constraints.filter(item => item.id !== current.id);
    else current.strength = "soft";
    return null;
  }
  if (current?.strength === "hard" && strength === "soft") return "Use an explicit relaxation request before softening a requirement.";
  if (current && wording !== current.wording && (negated.test(message) || !mentions(message, wording))) {
    return "Ask before changing the requirement.";
  }
  if (current && wording === current.wording && (!strength || strength === current.strength)) return null;
  const timezone = draft.origin?.selected?.timezone ?? draft.destination?.selected?.timezone ?? "UTC";
  const now = getClock().now();
  const constraint = constraintFromPreference(current?.id ?? randomUUID(), type, {
    value: wording, target, strength: strength ?? current?.strength ?? (type.startsWith("prefer_") ? "soft" : "hard"),
  }, now, timezone);
  if (type === "arrival_deadline" || type === "departure_time") {
    constraint.setAt = current?.wording === wording && current.setAt ? current.setAt : now.toISOString();
  }
  if (!structuredConstraintSchema.safeParse(constraint).success) return "Requirement value is out of range.";
  if (current) Object.assign(current, constraint);
  else draft.constraints.push(constraint);
  return null;
}

export function applyUpdate(turn: Turn, args: unknown): ToolReply {
  const parsed = updateSchema.safeParse(args);
  if (!parsed.success) return { ok: false, error: "Invalid trip update. Check fields, actions and values." };
  const { state, message } = turn;
  const { newTrip, edits, constraints, allowReorder } = parsed.data;
  const existing = state.draft;
  if (newTrip && (existing.origin || existing.destination || existing.stops.length || existing.constraints.length)
    && (negated.test(message) || !/\b(new trip|new route|start over|start again|start fresh|reset|clear (?:the |my )?trip|from scratch)\b/i.test(message))) {
    return { ok: false, error: "Keep the current trip unless the user requests a fresh start." };
  }
  const draft = newTrip ? createEmptyConversationState().draft : structuredClone(existing);
  let addedStop: string | undefined;
  for (const edit of edits) {
    if (edit.minutes === 0 && !/\b(?:0|zero)\s*(?:minutes?|mins?)\b/i.test(message)) delete edit.minutes;
    if (edit.action === "set" && edit.field === "origin" && edit.query && isCurrentLocationQuery(edit.query)) {
      edit.selection = "gps";
    }
    if (edit.action === "set" && edit.selection === "gps" && existing.origin?.selection === "named"
      && !/\b(here|current location|my location|gps|where i am)\b/i.test(message)) {
      return { ok: false, error: "Keep the specified origin unless the user requests GPS." };
    }
    const entry = edit.action === "duration" && edit.field === "stop" && addedStop
      ? { ...edit, field: addedStop } : edit;
    const pending = state.pending;
    const approvedField = pending && !pending.gpsCallId && !state.choices.length &&
      (!entry.query || mentions(pending.question, entry.query)) ? pending.field : null;
    const error = editPlace(draft, entry, message, approvedField);
    if (error) return { ok: false, error };
    if (edit.action === "add") {
      const index = edit.after ? draft.stops.findIndex(stop => stop.id === edit.after) + 1 : draft.stops.length - 1;
      addedStop = draft.stops[index]?.id;
    }
  }
  // A corrected tool call must not lose a stated visit length after an earlier
  // validation error. Trip limits such as "in 5 minutes" are separate.
  if (edits.some(edit => edit.action === "add")) {
    const visits = [...message.matchAll(/\bfor\s+(\d+(?:\.\d+)?\s*(?:hours?|hrs?|minutes?|mins?|seconds?|secs?))\b/gi)];
    const durations = draft.stops.map(stop => stop.minutes);
    for (const match of visits) {
      const seconds = parseDurationSeconds(match[1]!);
      if (seconds === null || seconds % 60 !== 0) continue;
      const index = durations.indexOf(seconds / 60);
      if (index < 0) return { ok: false, error: "Include the requested visit duration in minutes on the matching stop edit." };
      durations.splice(index, 1);
    }
  }
  for (const edit of constraints ?? []) {
    const error = editConstraint(draft, edit, message);
    if (error) return { ok: false, error };
  }
  if (draft.constraints.length > 40) return { ok: false, error: "Too many requirements." };
  if (allowReorder !== undefined) {
    if (allowReorder && !draft.allowReorder && (negated.test(message)
      || !/\b(reorder|any order|flexible order|optimi[sz]e|best order|either order|order doesn['’]?t matter)\b/i.test(message))) {
      return { ok: false, error: "Ask before allowing stops to be reordered." };
    }
    draft.allowReorder = allowReorder;
  }
  if (newTrip || JSON.stringify(draft) !== JSON.stringify(existing)) {
    state.draft = draft;
    invalidateRoutes(state);
    state.pending = null;
  }
  return { ok: true, data: draftSummary(state) };
}

export function setQuestion(turn: Turn, field: string | null, question: string): void {
  const { state } = turn;
  state.pending = { field, question };
  state.choices = [];
  const place = field && placeFor(state.draft, field);
  if (!field || !place || place.selected) return;
  const candidates = place.candidates.slice(0, 5);
  for (const candidate of candidates) {
    const { name, label } = candidate.location;
    state.choices.push({
      field, candidateId: candidate.candidateId,
      option: { id: randomUUID(), kind: "place", label: name ?? label, description: name && name !== label ? label : "" },
    });
  }
  if (candidates.length < 2) return;
  state.choices.push({
    field, option: { id: randomUUID(), kind: "delegate", label: "Choose for me", description: "Use the highest-ranked match" },
  });
  if (candidates.every(candidate => candidate.distanceMeters !== null)) {
    state.choices.push({
      field, option: { id: randomUUID(), kind: "closest", label: "Choose the closest", description: "By straight-line distance" },
    });
  }
}

const removable = new Set([
  "arrival_deadline", "departure_time", "maximum_duration", "maximum_budget",
  "maximum_detour_distance", "maximum_detour_duration", "maximum_total_detour_duration",
]);

export function proposalChoices(turn: Turn): void {
  const { state } = turn;
  state.pending = null;
  state.choices = [];
  if (!state.proposal) return;
  for (const alternative of state.alternatives) {
    const { waypoints, totalDistanceMeters, estimatedDrivingDurationSeconds, estimatedArrivalAt, timezone } = alternative;
    const distance = (totalDistanceMeters / 1000).toFixed(1);
    const minutes = Math.ceil(estimatedDrivingDurationSeconds / 60);
    const arrival = estimatedArrivalAt ? ` · Arrive ${formatZonedClock(new Date(estimatedArrivalAt), timezone ?? "UTC")}` : "";
    state.choices.push({
      alternative,
      option: {
        id: randomUUID(), kind: "route",
        label: waypoints.map(displayName).join(" → ") || "Alternative route",
        description: `${distance} km · ${minutes} min driving${arrival} · ${waypoints.map(stop => stop.label).join(" → ")}${alternative.feasibility === "infeasible" ? " · Needs changes" : ""}`,
      },
    });
  }
  for (const conflict of state.proposal.conflicts ?? []) {
    const constraint = state.draft.constraints.find(item => item.id === conflict.constraintId);
    if (!constraint || !removable.has(constraint.type)) continue;
    state.choices.push({
      constraintId: constraint.id,
      option: {
        id: randomUUID(), kind: "conflict", label: `Remove requirement: ${constraint.wording}`,
        description: "Recheck the trip with your other requirements kept",
      },
    });
  }
}

function choiceIndex(text: string): number | undefined {
  const ordinal = text.match(/^(?:the )?(first|second|third|fourth|fifth)(?: one| option)?$/);
  const number = text.match(/^(?:option |number |candidate |the )?([1-9]|10)(?: one)?$/);
  if (ordinal) return ["first", "second", "third", "fourth", "fifth"].indexOf(ordinal[1]!);
  return number ? Number(number[1]) - 1 : undefined;
}

function typedChoice(choices: Choice[], message: string): Choice | undefined {
  const text = normalizeText(message).replace(/^(?:please )?(?:choose|pick|select|use|take|go with) /, "").replace(/ please$/, "");
  if (!text) return;
  const index = choiceIndex(text);
  const matching = choices.filter(({ option }) => {
    if (option.kind === "closest" && /^(?:the )?(nearest|closest)(?: one)?$/.test(text)) return true;
    if (option.kind === "delegate" && /^(any|either)(?: one)?$|^you (?:choose|pick)$/.test(text)) return true;
    return [option.label, option.description].some(value => normalizeText(value) === text);
  });
  if (!matching.length && index !== undefined && choices[index]) matching.push(choices[index]!);
  const choice = matching.length === 1 ? matching[0] : undefined;
  if (choice?.constraintId) return;
  return choice;
}

function selectAlternative(state: ConversationState, alternative: TripProposal): void {
  const previous = state.proposal;
  if (!previous || Date.parse(alternative.expiresAt) <= Date.now()) throw new StaleChoiceError();
  const remaining = [...state.draft.stops];
  const stops = alternative.waypoints.map(waypoint => {
    const index = remaining.findIndex(stop => stop.selected?.id === waypoint.id);
    if (index >= 0) return remaining.splice(index, 1)[0];
    return undefined;
  });
  // A replacement candidate keeps its original stop identity, even after a reorder.
  for (const [index, waypoint] of alternative.waypoints.entries()) {
    if (stops[index]) continue;
    const matching = remaining.filter(stop => stop.candidates.some(candidate => candidate.location.id === waypoint.id));
    if (matching.length !== 1) throw new StaleChoiceError();
    const stop = matching[0]!;
    stops[index] = { ...stop, selected: waypoint };
    remaining.splice(remaining.indexOf(stop), 1);
  }
  if (remaining.length) throw new StaleChoiceError();
  state.draft.stops = stops.filter((stop): stop is DraftPlace => Boolean(stop));
  state.revision = previous.revision + 1;
  state.proposal = { ...alternative, proposalId: previous.proposalId, revision: state.revision };
  state.route = alternative.route;
  state.candidateRoutes = [];
  state.alternatives = [];
  state.choices = [];
}

export function chooseOption(turn: Turn, optionId: string | undefined): boolean {
  const { state } = turn;
  const choice = optionId !== undefined
    ? state.choices.find(item => item.option.id === optionId)
    : typedChoice(state.choices, turn.message);
  if (!choice) {
    if (optionId !== undefined) throw new StaleChoiceError();
    state.choices = [];
    return false;
  }
  if (state.proposal && Date.parse(state.proposal.expiresAt) <= Date.now()) throw new StaleChoiceError();
  if (choice.alternative) {
    selectAlternative(state, choice.alternative);
  } else if (choice.constraintId) {
    const constraint = state.draft.constraints.find(item => item.id === choice.constraintId);
    if (!constraint || !state.proposal?.conflicts?.some(item => item.constraintId === constraint.id)) throw new StaleChoiceError();
    state.draft.constraints = state.draft.constraints.filter(item => item.id !== constraint.id);
    invalidateRoutes(state);
  } else {
    const place = choice.field && placeFor(state.draft, choice.field);
    if (!place || place.selected || state.pending?.field !== choice.field) throw new StaleChoiceError();
    const candidates = place.candidates.slice(0, 5);
    const selected = choice.candidateId
      ? candidates.find(item => item.candidateId === choice.candidateId)
      : pickDelegatedCandidate(candidates, choice.option.kind === "closest" ? "closest" : "delegate");
    if (!selected) throw new StaleChoiceError();
    place.selected = selected.location;
    place.selection = choice.candidateId ? "named" : choice.option.kind === "closest" ? "nearest" : "delegate";
    invalidateRoutes(state);
  }
  state.pending = null;
  if (optionId) turn.message = choice.option.label;
  return true;
}
