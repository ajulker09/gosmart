import type { AiChatResponse, LocationResult, ProposalConfirmationResponse, SavedTrip, TripProposal } from "@gosmart/shared";
import { ApiError } from "./auth";

const CHAT_TIMEOUT_MS = 30_000;
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null; }
async function safeError(response: Response): Promise<ApiError> {
  let message = "AI chat is temporarily unavailable. Please try again.";
  try { const body: unknown = await response.json(); if (isRecord(body) && typeof body.error === "string") message = body.error; } catch { /* fallback */ }
  return new ApiError(message, response.status);
}
function parseProposal(value: unknown): TripProposal | null {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.proposalId !== "string" || typeof value.revision !== "number" || !isRecord(value.origin) || !isRecord(value.destination) || !Array.isArray(value.waypoints) || !isRecord(value.route)) throw new Error("The server returned an invalid trip proposal");
  return value as unknown as TripProposal;
}
export async function sendChatMessage(message: string, currentLocation: LocationResult | null): Promise<AiChatResponse> {
  const response = await fetch("/api/ai/chat", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, currentLocation }), signal: AbortSignal.timeout(CHAT_TIMEOUT_MS) });
  if (!response.ok) throw await safeError(response);
  const body: unknown = await response.json();
  if (!isRecord(body) || typeof body.message !== "string" || !body.message.trim() || typeof body.intent !== "string" || !(body.clarificationQuestion === null || typeof body.clarificationQuestion === "string")) throw new Error("The server returned an invalid AI response");
  return { message: body.message, intent: body.intent, tripIntent: body.tripIntent, clarificationQuestion: body.clarificationQuestion, proposal: parseProposal(body.proposal) };
}
export async function confirmProposal(proposal: TripProposal): Promise<SavedTrip> {
  const response = await fetch(`/api/ai/proposals/${encodeURIComponent(proposal.proposalId)}/confirm`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: proposal.revision }) });
  if (!response.ok) throw await safeError(response);
  const body = await response.json() as ProposalConfirmationResponse;
  if (!body.trip || typeof body.trip.tripId !== "string") throw new Error("Invalid confirmation response");
  return body.trip;
}
export async function rejectProposal(proposal: TripProposal): Promise<void> {
  const response = await fetch(`/api/ai/proposals/${encodeURIComponent(proposal.proposalId)}/reject`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: proposal.revision }) });
  if (!response.ok) throw await safeError(response);
}
