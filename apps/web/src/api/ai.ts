import type { PlanningPhase, ClarificationOption, AiChatResponse, LocationResult, ProposalConfirmationResponse, SavedTrip, TripProposal } from "@gosmart/shared";
import { ApiError } from "./auth";

const CHAT_TIMEOUT_MS = 60_000;
const phases: PlanningPhase[] = ["understanding", "locations", "routes", "constraints", "replanning"];

function parseOptions(value: unknown): ClarificationOption[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(item => isRecord(item) &&
    typeof item.id === "string" && typeof item.label === "string" && typeof item.description === "string" &&
    ["place", "closest", "delegate", "route", "conflict"].includes(String(item.kind)))) {
    throw new Error("Invalid clarification options");
  }
  return value;
}

async function readChat(response: Response, progress?: (phase: PlanningPhase) => void): Promise<unknown> {
  if (!response.ok) throw await safeError(response);
  if (!response.headers.get("Content-Type")?.includes("application/x-ndjson")) return response.json();
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error("Planning was interrupted. Please retry.");
    buffer += chunk.value;
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      const event = JSON.parse(line);
      if (phases.includes(event.phase)) progress?.(event.phase);
      else if (event.status === 200) return event.body;
      else throw await safeError(Response.json(event.body, { status: event.status }));
    }
  }
}
export type ChatLocationStatus = "granted" | "denied" | "unavailable" | "timeout" | "stale";

export interface ChatLocationPayload extends LocationResult {
  capturedAt?: string;
  accuracyMeters?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null; }
async function safeError(response: Response): Promise<ApiError> {
  let message = "AI chat is temporarily unavailable. Please try again.";
  let destinationQuery: string | undefined;
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === "string") message = body.error;
    if (isRecord(body) && typeof body.destinationQuery === "string") destinationQuery = body.destinationQuery;
  } catch { /* fallback */ }
  return Object.assign(new ApiError(message, response.status), { destinationQuery });
}
function parseProposal(value: unknown): TripProposal | null {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.proposalId !== "string" || typeof value.revision !== "number" || !isRecord(value.origin) || !isRecord(value.destination) || !Array.isArray(value.waypoints) || !isRecord(value.route)) throw new Error("The server returned an invalid trip proposal");
  return value as unknown as TripProposal;
}
function parseLocationRequest(value: unknown): AiChatResponse["locationRequest"] {
  if (value === null || value === undefined) return null;
  if (!isRecord(value) || value.purpose !== "origin") throw new Error("The server returned an invalid AI response");
  return { purpose: "origin" };
}
export async function sendChatMessage(
  message: string,
  currentLocation: ChatLocationPayload | null,
  options: { optionId?: string; onProgress?: (phase: PlanningPhase) => void; signal?: AbortSignal; continuePlanning?: boolean; locationStatus?: ChatLocationStatus } = {},
): Promise<AiChatResponse> {
  const timer = new AbortController();
  const started = performance.now();
  let timeout = setTimeout(() => timer.abort(new DOMException("Timed out", "TimeoutError")), CHAT_TIMEOUT_MS + 1_000);
  try {
    const response = await fetch("/api/ai/chat", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body: JSON.stringify({
        message,
        ...(options.optionId ? { optionId: options.optionId } : {}),
        currentLocation,
        ...(options.continuePlanning ? { continuePlanning: true } : {}),
        ...(options.locationStatus ? { locationStatus: options.locationStatus } : {}),
      }),
      signal: options.signal ? AbortSignal.any([options.signal, timer.signal]) : timer.signal,
    });
    const configured = Number(response.headers.get("X-Planning-Timeout-Ms"));
    if (configured >= 1000 && configured <= CHAT_TIMEOUT_MS) {
      clearTimeout(timeout);
      timeout = setTimeout(() => timer.abort(new DOMException("Timed out", "TimeoutError")),
        configured + 1_000 - (performance.now() - started));
    }
    const body = await readChat(response, options.onProgress);
    if (!isRecord(body) || typeof body.message !== "string" || !body.message.trim() || typeof body.intent !== "string" || !(body.clarificationQuestion === null || typeof body.clarificationQuestion === "string")) throw new Error("The server returned an invalid AI response");
    return {
      options: parseOptions(body.options),
      message: body.message,
      intent: body.intent,
      tripIntent: body.tripIntent,
      ...(typeof body.destinationQuery === "string" ? { destinationQuery: body.destinationQuery } : {}),
      clarificationQuestion: body.clarificationQuestion,
      proposal: parseProposal(body.proposal),
      locationRequest: parseLocationRequest(body.locationRequest),
    };
  } finally {
    clearTimeout(timeout);
  }
}
export async function confirmProposal(proposal: TripProposal, acknowledgeUnknownConstraints = false): Promise<SavedTrip> {
  const response = await fetch(`/api/ai/proposals/${encodeURIComponent(proposal.proposalId)}/confirm`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: proposal.revision, ...(acknowledgeUnknownConstraints ? { acknowledgeUnknownConstraints: true } : {}) }) });
  if (!response.ok) throw await safeError(response);
  const body = await response.json() as ProposalConfirmationResponse;
  if (!body.trip || typeof body.trip.tripId !== "string") throw new Error("Invalid confirmation response");
  return body.trip;
}
export async function rejectProposal(proposal: TripProposal): Promise<void> {
  const response = await fetch(`/api/ai/proposals/${encodeURIComponent(proposal.proposalId)}/reject`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: proposal.revision }) });
  if (!response.ok) throw await safeError(response);
}
