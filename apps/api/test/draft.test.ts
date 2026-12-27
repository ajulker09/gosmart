import { describe, expect, it } from "vitest";
import type { Turn } from "../src/ai/agent-contracts.js";
import { RequestBudget } from "../src/ai/budget.js";
import { createEmptyConversationState } from "../src/ai/conversation.store.js";
import { MemoryConversationStore as ConversationStore } from "./conversation.fixture.js";
import { applyUpdate, chooseOption, proposalChoices, setQuestion, StaleChoiceError } from "../src/ai/draft.js";

function trip(): Turn {
  const budget = new RequestBudget();
  budget.close();
  const turn: Turn = {
    state: createEmptyConversationState(), userId: "user", message: "Visit two cafes in 30 minutes",
    intent: "plan_trip", budget, attempts: new Map(), locationRequest: false,
  };
  expect(applyUpdate(turn, {
    edits: [
      { action: "add", field: "stop", query: "Cafe", minutes: 5 },
      { action: "add", field: "stop", query: "Cafe", minutes: 10 },
    ],
    constraints: [{ action: "set", type: "maximum_duration", wording: "30 minutes" }],
  }).ok).toBe(true);
  return turn;
}

function addCandidates(turn: Turn) {
  const stop = turn.state.draft.stops[0]!;
  stop.candidates = ["Main Street", "Water Street"].map((label, index) => ({
    candidateId: label, rank: index + 1, distanceMeters: 500 - index * 100, score: 1,
    location: { id: label, label, name: "Cafe", resultType: "place", latitude: 47.5, longitude: -52.7 },
  }));
  return stop;
}

describe("trip draft", () => {
  it("keeps a stated visit on a corrected call and rejects an omitted duration", () => {
    const turn = trip();
    turn.message = "Add another stop for 10 minutes and arrive in 5 minutes";
    const add = { action: "add", field: "stop", query: "Museum" };
    expect(applyUpdate(turn, { edits: [add, { action: "duration", field: "stop", minutes: 10 }] }).ok).toBe(true);
    expect(turn.state.draft.stops.at(-1)?.minutes).toBe(10);
    turn.message = "Add a visit for 45 minutes";
    expect(applyUpdate(turn, { edits: [add] }).ok).toBe(false);
    expect(turn.state.draft.stops).toHaveLength(3);
  });

  it("keeps distinct IDs across reordering and isolates stored copies", () => {
    const turn = trip();
    const [first, second] = turn.state.draft.stops;
    expect(first!.id).not.toEqual(second!.id);
    turn.message = "Move the second cafe first";
    expect(applyUpdate(turn, { edits: [{ action: "move", field: second!.id }] }).ok).toBe(true);
    const store = new ConversationStore();
    store.set("user", "trip", turn.state);
    turn.state.draft.stops.pop();
    const copy = store.get("trip");
    expect(copy.draft.stops.map(stop => stop.id)).toEqual([second!.id, first!.id]);
    copy.draft.stops[0]!.minutes = 0;
    expect(store.get("trip").draft.stops[0]!.minutes).toBe(10);
  });

  it("rejects an entire invalid update and protects previous requirements", () => {
    const turn = trip();
    turn.message = "Finish at the library";
    const original = structuredClone(turn.state);
    const destination = { action: "set", field: "destination", query: "Library" };
    for (const update of [
      { edits: [destination, { action: "remove", field: turn.state.draft.stops[0]!.id }] },
      { edits: [destination, { action: "move", field: "stop:1" }] },
      { edits: [destination], newTrip: true },
      { edits: [destination], constraints: [{ action: "set", type: "maximum_duration", wording: "30 minutes", strength: "soft" }] },
      { edits: [destination], permission: true },
    ]) {
      expect(applyUpdate(turn, update).ok).toBe(false);
      expect(turn.state).toEqual(original);
    }
    expect(applyUpdate(turn, { edits: [destination] }).ok).toBe(true);
    expect(turn.state.draft.constraints[0]).toMatchObject({ durationSeconds: 1800, strength: "hard" });
    turn.message = "Don't remove the cafe";
    expect(applyUpdate(turn, { edits: [{ action: "remove", field: turn.state.draft.stops[0]!.id }] }).ok).toBe(false);
  });

  it("applies a pending draft replacement after one affirmative reply", () => {
    const turn = trip();
    turn.state.draft.destination = {
      id: "destination", query: "Old Library", selection: "named", minutes: null,
      candidates: [], selected: { id: "old", label: "Old Library", latitude: 47, longitude: -52, resultType: "amenity" },
    };
    turn.state.route = { geometry: { type: "MultiLineString", coordinates: [[[-52, 47], [-52.1, 47.1]]] }, distanceMeters: 1000, durationSeconds: 300, legs: [{ distanceMeters: 1000, durationSeconds: 300, instructions: [] }] };
    turn.state.pending = { field: "destination", question: "Replace Old Library with Central Library?" };
    turn.message = "Yes";

    expect(applyUpdate(turn, {
      edits: [{ action: "set", field: "destination", query: "Central Library" }],
    })).toMatchObject({ ok: true });
    expect(turn.state.draft.destination).toMatchObject({ query: "Central Library", selected: null, candidates: [] });
    expect(turn.state.route).toBeNull();
    expect(turn.state.pending).toBeNull();
  });

  it("requires an unambiguous choice and rejects reused IDs", () => {
    const turn = trip();
    const stop = addCandidates(turn);
    setQuestion(turn, stop.id, "Which cafe?");
    const id = turn.state.choices[0]!.option.id;
    turn.message = "Cafe";
    expect(chooseOption(turn, undefined)).toBe(false);
    expect(() => chooseOption(turn, id)).toThrow(StaleChoiceError);
    setQuestion(turn, stop.id, "Which cafe?");
    turn.message = "2";
    expect(chooseOption(turn, undefined)).toBe(true);
    expect(stop.selected?.label).toBe("Water Street");
    expect(() => chooseOption(turn, id)).toThrow(StaleChoiceError);
  });

  it.each(["the second one", "Water Street", "nearest"])("reuses a stored candidate for %s", message => {
    const turn = trip();
    const stop = addCandidates(turn);
    const select = { action: "select", field: stop.id, candidate: 1 };
    expect(applyUpdate(turn, { edits: [select] }).ok).toBe(false);
    setQuestion(turn, stop.id, "Which cafe?");
    turn.message = message;
    expect(chooseOption(turn, undefined)).toBe(true);
    expect(stop.selected?.label).toBe("Water Street");
  });

  it("keeps stored candidates on a policy change and updates a deadline only with explicit wording", () => {
    const turn = trip();
    const stop = addCandidates(turn);
    turn.message = "Use the nearest cafe and arrive by 5 pm";
    const deadline = { action: "set", type: "arrival_deadline", wording: "5 pm" };
    expect(applyUpdate(turn, {
      edits: [{ action: "set", field: stop.id, query: stop.query, selection: "nearest" }],
      constraints: [deadline],
    }).ok).toBe(true);
    expect(turn.state.draft.stops[0]!.selected?.label).toBe("Water Street");
    const update = { edits: [], constraints: [{ ...deadline, wording: "6 pm" }] };
    expect(applyUpdate(turn, update).ok).toBe(false);
    turn.message = "Change the deadline to 6 pm";
    expect(applyUpdate(turn, update).ok).toBe(true);
    expect(turn.state.draft.constraints[1]).toMatchObject({ wording: "6 pm", strength: "hard" });
  });

  it("removes only the designated conflict after a button choice", () => {
    const turn = trip();
    const { state } = turn;
    const location = { id: "start", label: "Start", resultType: "place", latitude: 47.5, longitude: -52.7 };
    const endpoint = { ...location, estimatedStopDurationSeconds: 0 };
    state.proposal = {
      proposalId: "trip", revision: 1, expiresAt: new Date(Date.now() + 60_000).toISOString(),
      origin: endpoint, destination: endpoint, waypoints: [],
      route: { geometry: { type: "MultiLineString", coordinates: [] }, distanceMeters: 1000, durationSeconds: 300, legs: [] },
      totalDistanceMeters: 1000, estimatedDrivingDurationSeconds: 300, estimatedStopDurationSeconds: 0,
      assumptions: [], unresolvedConstraints: [], explanation: "Too late",
      conflicts: [{ constraintId: state.draft.constraints[0]!.id, constraintType: "maximum_duration", explanation: "Too late", alternatives: [] }],
    };
    proposalChoices(turn);
    const option = state.choices[0]!.option;
    turn.message = option.label;
    expect(chooseOption(turn, undefined)).toBe(false);
    expect(state.draft.constraints).toHaveLength(1);
    proposalChoices(turn);
    expect(chooseOption(turn, state.choices[0]!.option.id)).toBe(true);
    expect(state.draft.constraints).toHaveLength(0);
    expect(state.proposal).toBeNull();
    expect(state.draft.stops).toHaveLength(2);
  });
});
