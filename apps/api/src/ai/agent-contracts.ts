import type { ClarificationOption, ComputedRoute, LocationResult, TripProposal } from "@gosmart/shared";
import type { StructuredConstraint, UserIntent } from "./ai.schemas.js";
import type { StoredCandidate } from "./location-resolution.js";
import type { RequestBudget } from "./budget.js";

export type Selection = "named" | "ask" | "nearest" | "fastest" | "delegate" | "along_route" | "gps";
export interface DraftPlace {
  id: string;
  query: string;
  selection: Selection;
  minutes: number | null;
  candidates: StoredCandidate[];
  selected: LocationResult | null;
}

export interface TripDraft {
  origin: DraftPlace | null;
  destination: DraftPlace | null;
  stops: DraftPlace[];
  constraints: StructuredConstraint[];
  allowReorder: boolean;
}

export interface ConversationState {
  draft: TripDraft;
  history: { role: "user" | "assistant"; content: string }[];
  pending: { field: string | null; question: string } | null;
  choices: { option: ClarificationOption; field?: string; candidateId?: string; alternative?: TripProposal; constraintId?: string }[];
  gps: { location: LocationResult; capturedAt: string } | null;
  gpsStatus: "unknown" | "requested" | "resolved" | "denied" | "unavailable" | "timeout" | "stale";
  route: ComputedRoute | null;
  baseline: ComputedRoute | null;
  candidateRoutes: { location: LocationResult; route: ComputedRoute }[];
  proposal: TripProposal | null;
  alternatives: TripProposal[];
  revision: number;
  status: "idle" | "planning" | "clarifying" | "proposed" | "confirmed";
  cache: { key: string; result: unknown; at: number }[];
}

export interface Turn {
  state: ConversationState;
  userId: string;
  message: string;
  budget: RequestBudget;
  attempts: Map<string, number>;
  intent: UserIntent;
  locationRequest: boolean;
}

export interface FunctionCall {
  id: string;
  name: string;
  args: unknown;
}

export type ToolReply = { ok: true; data: unknown } | { ok: false; error: string; retryable?: boolean };
export interface ToolSpec {
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelStep {
  calls: FunctionCall[];
  text: string;
}

export type Model = (turn: Turn, previous: { call: FunctionCall; result: ToolReply }[]) => Promise<ModelStep>;

// Native function arguments. A field is "origin", "destination" or an opaque
// stop ID. Server-side code owns the coordinates and assigns new IDs.
export interface TripEdit {
  action: "set" | "add" | "remove" | "move" | "select" | "duration" | "policy";
  field: string;
  query?: string;
  selection?: Selection;
  minutes?: number;
  after?: string;
  candidate?: number;
}

export interface TripUpdate {
  newTrip?: boolean;
  edits: TripEdit[];
  constraints?: { action: "set" | "remove" | "relax"; type: StructuredConstraint["type"]; wording: string; strength?: "hard" | "soft"; target?: string }[];
  allowReorder?: boolean;
}
