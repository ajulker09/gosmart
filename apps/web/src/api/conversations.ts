import type {
  ClarificationOption,
  ConversationDetail,
  ConversationListResponse,
  ConversationMessageRecord,
  ConversationMessagesResponse,
  ConversationStatus,
  ConversationSummary,
  RenameConversationRequest,
  TripProposal,
} from "@gosmart/shared";
import { ApiError } from "./auth";
import { parseTrip } from "./trips";

const statuses: ConversationStatus[] = ["idle", "clarifying", "proposed", "confirmed"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function invalid(): never {
  throw new Error("The server returned an invalid conversation response");
}

export function parseOptions(value: unknown): ClarificationOption[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(item => isRecord(item) &&
    typeof item.id === "string" && typeof item.label === "string" && typeof item.description === "string" &&
    ["place", "closest", "delegate", "route", "conflict"].includes(String(item.kind)))) {
    throw new Error("Invalid clarification options");
  }
  return value;
}

export function parseProposal(value: unknown): TripProposal | null {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.proposalId !== "string" || typeof value.revision !== "number" || !isRecord(value.origin) || !isRecord(value.destination) || !Array.isArray(value.waypoints) || !isRecord(value.route)) throw new Error("The server returned an invalid trip proposal");
  return value as unknown as TripProposal;
}

export function parseRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) invalid();
  return value;
}

export function parseConversationSummary(value: unknown): ConversationSummary {
  if (!isRecord(value) || typeof value.conversationId !== "string" || !value.conversationId ||
    typeof value.title !== "string" || typeof value.createdAt !== "string" || typeof value.updatedAt !== "string") invalid();
  return { conversationId: value.conversationId, title: value.title, createdAt: value.createdAt, updatedAt: value.updatedAt };
}

export function parseConversationMessages(value: unknown): ConversationMessageRecord[] {
  if (!Array.isArray(value)) invalid();
  return value.map((item: unknown) => {
    if (!isRecord(item) || typeof item.messageId !== "string" || typeof item.position !== "number" ||
      !Number.isInteger(item.position) || (item.role !== "user" && item.role !== "assistant") ||
      typeof item.content !== "string" || !Array.isArray(item.options) || typeof item.createdAt !== "string") invalid();
    return {
      messageId: item.messageId,
      position: item.position,
      role: item.role,
      content: item.content,
      options: parseOptions(item.options),
      createdAt: item.createdAt,
    };
  });
}

function parseDetail(value: unknown): ConversationDetail {
  if (!isRecord(value) || typeof value.hasEarlierMessages !== "boolean" ||
    !statuses.includes(value.status as ConversationStatus) ||
    !(value.clarificationQuestion === null || typeof value.clarificationQuestion === "string") ||
    typeof value.proposalExpired !== "boolean" ||
    !(value.destinationQuery == null || typeof value.destinationQuery === "string")) invalid();
  return {
    conversation: parseConversationSummary(value.conversation),
    revision: parseRevision(value.revision),
    messages: parseConversationMessages(value.messages),
    hasEarlierMessages: value.hasEarlierMessages,
    status: value.status as ConversationStatus,
    tripIntent: value.tripIntent,
    clarificationQuestion: value.clarificationQuestion,
    proposal: parseProposal(value.proposal),
    proposalExpired: value.proposalExpired,
    confirmedTrip: value.confirmedTrip === null ? null : parseTrip(value.confirmedTrip),
    ...(typeof value.destinationQuery === "string" ? { destinationQuery: value.destinationQuery } : {}),
  };
}

async function safeError(response: Response): Promise<ApiError> {
  let message = "Conversations are temporarily unavailable. Please try again.";
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === "string") message = body.error;
  } catch { /* fallback */ }
  return new ApiError(message, response.status);
}

export function conversationPath(conversationId: string) {
  return `/api/conversations/${encodeURIComponent(conversationId)}`;
}

async function request(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(path, { ...init, credentials: "same-origin", ...(signal ? { signal } : {}) });
  if (!response.ok) throw await safeError(response);
  return response;
}

export async function listConversations(cursor?: string | null, signal?: AbortSignal): Promise<ConversationListResponse> {
  const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
  const body: unknown = await (await request(`/api/conversations${query}`, {}, signal)).json();
  if (!isRecord(body) || !Array.isArray(body.conversations) || !(body.nextCursor === null || typeof body.nextCursor === "string")) invalid();
  return { conversations: body.conversations.map(parseConversationSummary), nextCursor: body.nextCursor };
}

export async function createConversation(signal?: AbortSignal): Promise<ConversationDetail> {
  return parseDetail(await (await request("/api/conversations", { method: "POST" }, signal)).json());
}

export async function getConversation(conversationId: string, signal?: AbortSignal): Promise<ConversationDetail> {
  const detail = parseDetail(await (await request(conversationPath(conversationId), {}, signal)).json());
  if (detail.conversation.conversationId !== conversationId) invalid();
  return detail;
}

export async function getEarlierMessages(conversationId: string, before: number, signal?: AbortSignal): Promise<ConversationMessagesResponse> {
  const query = new URLSearchParams({ before: String(before) });
  const body: unknown = await (await request(`${conversationPath(conversationId)}/messages?${query}`, {}, signal)).json();
  if (!isRecord(body) || typeof body.hasEarlierMessages !== "boolean") invalid();
  return { messages: parseConversationMessages(body.messages), hasEarlierMessages: body.hasEarlierMessages };
}

export async function renameConversation(conversationId: string, title: string): Promise<ConversationSummary> {
  const payload: RenameConversationRequest = { title };
  const body: unknown = await (await request(conversationPath(conversationId), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })).json();
  if (!isRecord(body)) invalid();
  const summary = parseConversationSummary(body.conversation);
  if (summary.conversationId !== conversationId) invalid();
  return summary;
}

export async function deleteConversation(conversationId: string): Promise<void> {
  await request(conversationPath(conversationId), { method: "DELETE" });
}
