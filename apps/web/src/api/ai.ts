import type { AiChatResponse, LocationResult, ProposalConfirmationResponse, SavedTrip, TripProposal } from "@gosmart/shared";
import { ApiError } from "./auth";

const CHAT_TIMEOUT_MS = 10_000;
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
  options: { signal?: AbortSignal; continuePlanning?: boolean; locationStatus?: ChatLocationStatus } = {},
): Promise<AiChatResponse> {
  const response = await fetch("/api/ai/chat", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      currentLocation,
      ...(options.continuePlanning ? { continuePlanning: true } : {}),
      ...(options.locationStatus ? { locationStatus: options.locationStatus } : {}),
    }),
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(CHAT_TIMEOUT_MS)]) : AbortSignal.timeout(CHAT_TIMEOUT_MS),
  });
  if (!response.ok) throw await safeError(response);
  const body: unknown = await response.json();
  if (!isRecord(body) || typeof body.message !== "string" || !body.message.trim() || typeof body.intent !== "string" || !(body.clarificationQuestion === null || typeof body.clarificationQuestion === "string")) throw new Error("The server returned an invalid AI response");
  return {
    message: body.message,
    intent: body.intent,
    tripIntent: body.tripIntent,
    ...(typeof body.destinationQuery === "string" ? { destinationQuery: body.destinationQuery } : {}),
    clarificationQuestion: body.clarificationQuestion,
    proposal: parseProposal(body.proposal),
    locationRequest: parseLocationRequest(body.locationRequest),
  };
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
