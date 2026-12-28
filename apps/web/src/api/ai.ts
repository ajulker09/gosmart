import type { PlanningPhase, AiChatResponse, ConversationProposalResponse, ConversationRevisionResponse, ConversationTurnResponse, LocationResult, TripProposal } from "@gosmart/shared";
import { ApiError } from "./auth";
import { conversationPath, parseConversationMessages, parseConversationSummary, parseOptions, parseProposal, parseRevision } from "./conversations";
import { parseTrip } from "./trips";

const CHAT_TIMEOUT_MS = 60_000;
const phases: PlanningPhase[] = ["understanding", "locations", "routes", "constraints", "replanning"];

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
  capturedAt: string;
  accuracyMeters?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null; }
async function safeError(response: Response): Promise<ApiError> {
  let message = "AI chat is temporarily unavailable. Please try again.";
  let destinationQuery: string | undefined;
  let code: string | undefined;
  try {
    let body: unknown = await response.json();
    // A stream that fails before any progress event arrives as an NDJSON event with the error status.
    if (isRecord(body) && typeof body.status === "number" && isRecord(body.body)) body = body.body;
    if (isRecord(body) && typeof body.error === "string") message = body.error;
    if (isRecord(body) && typeof body.destinationQuery === "string") destinationQuery = body.destinationQuery;
    if (isRecord(body) && typeof body.code === "string") code = body.code;
  } catch { /* fallback */ }
  return Object.assign(new ApiError(message, response.status), { destinationQuery, code });
}
export function isConversationConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && "code" in error && error.code === "conversation_conflict";
}
function parseLocationRequest(value: unknown): AiChatResponse["locationRequest"] {
  if (value === null || value === undefined) return null;
  if (!isRecord(value) || value.purpose !== "origin") throw new Error("The server returned an invalid AI response");
  return { purpose: "origin" };
}
export async function sendChatMessage(
  conversationId: string,
  message: string,
  currentLocation: ChatLocationPayload | null,
  options: { expectedRevision: number; optionId?: string; onProgress?: (phase: PlanningPhase) => void; signal?: AbortSignal; continuePlanning?: boolean; locationStatus?: ChatLocationStatus },
): Promise<ConversationTurnResponse> {
  const timer = new AbortController();
  const started = performance.now();
  let timeout = setTimeout(() => timer.abort(new DOMException("Timed out", "TimeoutError")), CHAT_TIMEOUT_MS + 1_000);
  try {
    const response = await fetch(`${conversationPath(conversationId)}/messages`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body: JSON.stringify({
        message,
        ...(options.optionId ? { optionId: options.optionId } : {}),
        currentLocation,
        ...(options.continuePlanning ? { continuePlanning: true } : {}),
        ...(options.locationStatus ? { locationStatus: options.locationStatus } : {}),
        expectedRevision: options.expectedRevision,
        requestId: crypto.randomUUID(),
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
    const conversation = parseConversationSummary(body.conversation);
    if (conversation.conversationId !== conversationId) throw new Error("The server returned an invalid AI response");
    return {
      conversation,
      revision: parseRevision(body.revision),
      messages: parseConversationMessages(body.messages),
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
function proposalPath(conversationId: string, proposal: TripProposal) {
  return `${conversationPath(conversationId)}/proposals/${encodeURIComponent(proposal.proposalId)}`;
}
export async function confirmProposal(conversationId: string, proposal: TripProposal, acknowledgeUnknownConstraints = false): Promise<ConversationProposalResponse> {
  const response = await fetch(`${proposalPath(conversationId, proposal)}/confirm`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: proposal.revision, ...(acknowledgeUnknownConstraints ? { acknowledgeUnknownConstraints: true } : {}) }) });
  if (!response.ok) throw await safeError(response);
  const body: unknown = await response.json();
  if (!isRecord(body) || typeof body.proposalId !== "string" || typeof body.revision !== "number") throw new Error("Invalid confirmation response");
  return { trip: parseTrip(body.trip), proposalId: body.proposalId, revision: body.revision, conversationRevision: parseRevision(body.conversationRevision) };
}
export async function rejectProposal(conversationId: string, proposal: TripProposal): Promise<ConversationRevisionResponse> {
  const response = await fetch(`${proposalPath(conversationId, proposal)}/reject`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: proposal.revision }) });
  if (!response.ok) throw await safeError(response);
  const body: unknown = await response.json();
  if (!isRecord(body)) throw new Error("Invalid rejection response");
  return { conversationRevision: parseRevision(body.conversationRevision) };
}
