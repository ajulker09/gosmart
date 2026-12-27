import type {
  ClarificationOption, ConversationMessageRecord, ConversationSummary,
} from "@gosmart/shared";
import { z } from "zod";
import { getPrismaClient } from "../database.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { ConversationState } from "./agent-contracts.js";
import { constraintStrengthSchema, structuredConstraintSchema } from "./ai.schemas.js";
import { locationSchema, routeSchema } from "./tool-registry.js";

export type { ConversationState } from "./agent-contracts.js";
export type ConversationMessage = ConversationState["history"][number];
export type CurrentLocationStatus = ConversationState["gpsStatus"];
export type StoredChoice = ConversationState["choices"][number];

export const MAX_HISTORY_MESSAGES = 12;
export const MAX_CONFIRMED_TRIPS = 20;
export const TOOL_CACHE_TTL_MS = 15 * 60_000;
const MAX_TOOL_CACHE = 50;
export const CONVERSATION_SCHEMA_VERSION = 1;

export class ConversationNotFoundError extends Error {}
export class ConversationConflictError extends Error {}
export class InvalidConversationStateError extends Error {}

export function createEmptyConversationState(): ConversationState {
  return {
    draft: { origin: null, destination: null, stops: [], constraints: [], allowReorder: false },
    history: [],
    pending: null,
    choices: [],
    gps: null,
    gpsStatus: "unknown",
    route: null,
    baseline: null,
    candidateRoutes: [],
    proposal: null,
    alternatives: [],
    revision: 0,
    status: "idle",
    cache: [],
    confirmedTripIds: [],
  };
}

const finite = z.number().finite();
const optionalText = z.string().nullable().optional();
const optionalNumber = finite.nullable().optional();

export const clarificationOptionSchema = z.looseObject({
  id: z.string().min(1),
  kind: z.enum(["place", "closest", "delegate", "route", "conflict"]),
  label: z.string(),
  description: z.string(),
});

const storedRouteSchema = routeSchema.extend({
  geometry: z.object({
    type: z.literal("MultiLineString"),
    coordinates: z.array(z.array(z.array(finite).min(2))),
  }),
  legs: z.array(routeSchema.shape.legs.element),
});

const proposalStopSchema = z.looseObject({ estimatedStopDurationSeconds: finite.nonnegative() })
  .and(locationSchema);

export const tripProposalSchema = z.looseObject({
  proposalId: z.string().min(1),
  revision: z.number().int().nonnegative(),
  expiresAt: z.iso.datetime(),
  origin: proposalStopSchema,
  destination: proposalStopSchema,
  waypoints: z.array(proposalStopSchema),
  route: storedRouteSchema,
  totalDistanceMeters: finite.nonnegative(),
  estimatedDrivingDurationSeconds: finite.nonnegative(),
  estimatedStopDurationSeconds: finite.nonnegative(),
  assumptions: z.array(z.string()),
  unresolvedConstraints: z.array(z.string()),
  explanation: z.string(),
  estimatedTripDurationSeconds: finite.nonnegative().optional(),
  estimatedArrivalAt: optionalText,
  departureAt: optionalText,
  timezone: optionalText,
  detourDistanceMeters: optionalNumber,
  detourDurationSeconds: optionalNumber,
  stopDurations: z.array(z.looseObject({
    name: z.string(), durationSeconds: finite.nonnegative(), isEstimate: z.boolean(),
  })).optional(),
  constraintEvaluations: z.array(z.looseObject({
    constraintId: z.string(),
    constraintType: z.string(),
    strength: constraintStrengthSchema,
    requiredValue: z.string(),
    actualValue: z.string().nullable(),
    status: z.enum(["satisfied", "violated", "unknown", "not_applicable"]),
    evidence: z.array(z.string()),
    explanation: z.string(),
  })).optional(),
  conflicts: z.array(z.looseObject({
    constraintId: z.string(),
    constraintType: z.string(),
    explanation: z.string(),
    alternatives: z.array(z.string()),
  })).optional(),
  feasibility: z.enum(["feasible", "infeasible", "unknown"]).optional(),
  canConfirm: z.boolean().optional(),
  requiresUnknownAcknowledgement: z.boolean().optional(),
  rankingExplanation: optionalText,
  arrivalDeadlineAt: optionalText,
});

const draftPlaceSchema = z.looseObject({
  id: z.string().min(1),
  query: z.string().min(1),
  selection: z.enum(["named", "ask", "nearest", "fastest", "delegate", "along_route", "gps"]),
  minutes: finite.nonnegative().nullable(),
  candidates: z.array(z.looseObject({
    candidateId: z.string().min(1),
    rank: finite,
    location: locationSchema,
    score: finite,
    distanceMeters: finite.nullable(),
  })),
  selected: locationSchema.nullable(),
});

const persistedStateSchema = z.looseObject({
  draft: z.looseObject({
    origin: draftPlaceSchema.nullable(),
    destination: draftPlaceSchema.nullable(),
    stops: z.array(draftPlaceSchema).max(10),
    constraints: z.array(structuredConstraintSchema).max(40),
    allowReorder: z.boolean(),
  }),
  pending: z.looseObject({
    field: z.string().nullable(),
    question: z.string(),
    gpsCallId: z.string().optional(),
  }).nullable(),
  choices: z.array(z.looseObject({
    option: clarificationOptionSchema,
    field: z.string().optional(),
    candidateId: z.string().optional(),
    alternative: tripProposalSchema.optional(),
    constraintId: z.string().optional(),
  })),
  gps: z.looseObject({ location: locationSchema, capturedAt: z.string() }).nullable(),
  gpsStatus: z.enum(["unknown", "requested", "resolved", "denied", "unavailable", "timeout", "stale"]),
  route: storedRouteSchema.nullable(),
  baseline: storedRouteSchema.nullable(),
  candidateRoutes: z.array(z.looseObject({ location: locationSchema, route: storedRouteSchema })),
  proposal: tripProposalSchema.nullable(),
  alternatives: z.array(tripProposalSchema),
  revision: z.number().int().nonnegative(),
  status: z.enum(["idle", "planning", "clarifying", "proposed", "confirmed"]),
  cache: z.array(z.looseObject({ key: z.string(), result: z.unknown(), at: finite })),
  confirmedTripIds: z.array(z.string().min(1)).max(MAX_CONFIRMED_TRIPS),
});

type PersistedState = Omit<ConversationState, "history">;

/** PostgreSQL text and JSONB cannot store NUL characters. */
export function storableText(value: string): string {
  return value.includes("\u0000") ? value.replaceAll("\u0000", "") : value;
}

function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "string" ? storableText(item) : item)) as Prisma.InputJsonValue;
}

function sanitize(state: PersistedState): PersistedState {
  const now = Date.now();
  const { history: _history, ...rest } = state as ConversationState;
  return {
    ...rest,
    // GPS is conversation-scoped evidence. Keep it so an authorized, fresh
    // position survives the next turn; freshness is enforced before use.
    gps: rest.gps,
    gpsStatus: rest.gpsStatus,
    cache: rest.cache.filter(item => now - item.at < TOOL_CACHE_TTL_MS).slice(-MAX_TOOL_CACHE),
    confirmedTripIds: rest.confirmedTripIds.slice(-MAX_CONFIRMED_TRIPS),
  };
}

/** Validate and prepare agent state for storage. */
export function encodeConversationState(state: ConversationState): Prisma.InputJsonValue {
  const stored = sanitize(state);
  persistedStateSchema.parse(stored);
  return toJson(stored);
}

export function decodeConversationState(
  value: unknown, schemaVersion: number, history: ConversationMessage[] = [],
): ConversationState {
  if (schemaVersion !== CONVERSATION_SCHEMA_VERSION || !persistedStateSchema.safeParse(value).success) {
    throw new InvalidConversationStateError("Stored conversation state is invalid");
  }
  return { ...sanitize(value as PersistedState), history: history.slice(-MAX_HISTORY_MESSAGES) };
}

export interface LoadedConversation {
  state: ConversationState;
  revision: number;
}

export interface MessageMetadata {
  intent: string;
  clarificationQuestion: string | null;
  proposalId?: string;
  proposalRevision?: number;
  options: ClarificationOption[];
}

export interface NewConversationMessage extends ConversationMessage {
  metadata?: MessageMetadata;
}

export interface TurnMessages {
  requestId?: string;
  messages: NewConversationMessage[];
  /** Replace the latest assistant message instead of appending. */
  replaceLastAssistant?: boolean;
  autoTitle?: string | null;
  /** Throws to roll back the transaction before it commits. */
  assertActive?: () => void;
}

export interface CommittedConversation {
  conversation: ConversationSummary;
  revision: number;
  messages: ConversationMessageRecord[];
}

export interface ConversationStore {
  load(userId: string, conversationId: string): Promise<LoadedConversation>;
  hasRequest(userId: string, conversationId: string, requestId: string): Promise<boolean>;
  commit(
    userId: string, conversationId: string, expectedRevision: number,
    state: ConversationState, turn: TurnMessages,
  ): Promise<CommittedConversation>;
}

export const summarySelect = {
  conversationId: true, title: true, createdAt: true, updatedAt: true,
} as const;

export const messageSelect = {
  messageId: true, position: true, role: true, content: true, createdAt: true,
} as const;

export function toSummary(row: {
  conversationId: string; title: string; createdAt: Date; updatedAt: Date;
}): ConversationSummary {
  return {
    conversationId: row.conversationId,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toMessageRecord(row: {
  messageId: string; position: number; role: "USER" | "ASSISTANT"; content: string; createdAt: Date;
}, options: ClarificationOption[] = []): ConversationMessageRecord {
  return {
    messageId: row.messageId,
    position: row.position,
    role: row.role === "USER" ? "user" : "assistant",
    content: row.content,
    options,
    createdAt: row.createdAt.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

export class PrismaConversationStore implements ConversationStore {
  async load(userId: string, conversationId: string): Promise<LoadedConversation> {
    const row = await getPrismaClient().$transaction(transaction => transaction.conversation.findFirst({
      where: { conversationId, userId },
      select: {
        state: { select: { state: true, schemaVersion: true, revision: true } },
        messages: {
          orderBy: { position: "desc" },
          take: MAX_HISTORY_MESSAGES,
          select: { role: true, content: true },
        },
      },
    }), { isolationLevel: "RepeatableRead" });
    if (!row?.state) throw new ConversationNotFoundError();
    const history = row.messages.reverse().map(({ role, content }): ConversationMessage => ({
      role: role === "USER" ? "user" : "assistant", content,
    }));
    return {
      state: decodeConversationState(row.state.state, row.state.schemaVersion, history),
      revision: row.state.revision,
    };
  }

  async hasRequest(userId: string, conversationId: string, requestId: string): Promise<boolean> {
    const existing = await getPrismaClient().conversationMessage.findFirst({
      where: { conversationId, requestId, conversation: { userId } },
      select: { messageId: true },
    });
    return existing !== null;
  }

  async commit(
    userId: string, conversationId: string, expectedRevision: number,
    state: ConversationState, turn: TurnMessages,
  ): Promise<CommittedConversation> {
    const encoded = encodeConversationState(state);
    const options = state.choices.map(choice => choice.option);
    try {
      return await getPrismaClient().$transaction(async transaction => {
        // Lock the conversation first so a concurrent delete cannot deadlock with this write.
        const locked = await transaction.$queryRaw<{ autoTitle: boolean }[]>`
          SELECT "autoTitle" FROM "Conversation"
          WHERE "conversationId" = ${conversationId}::uuid AND "userId" = ${userId}::uuid
          FOR UPDATE`;
        const current = locked[0];
        if (!current) throw new ConversationNotFoundError();

        const now = new Date();
        const updated = await transaction.conversationState.updateMany({
          where: { conversationId, revision: expectedRevision, conversation: { userId } },
          data: {
            state: encoded,
            schemaVersion: CONVERSATION_SCHEMA_VERSION,
            revision: { increment: 1 },
            updatedAt: now,
          },
        });
        if (updated.count === 0) throw new ConversationConflictError();

        const written: ConversationMessageRecord[] = [];
        if (turn.messages.length) {
          const last = await transaction.conversationMessage.findFirst({
            where: { conversationId, conversation: { userId } },
            orderBy: { position: "desc" },
            select: { messageId: true, position: true, role: true },
          });
          if (turn.replaceLastAssistant) {
            const replacement = turn.messages[0]!;
            if (!last || last.role !== "ASSISTANT") throw new ConversationConflictError();
            const row = await transaction.conversationMessage.update({
              where: { messageId: last.messageId },
              data: {
                content: storableText(replacement.content),
                ...(replacement.metadata ? { metadata: toJson(replacement.metadata) } : {}),
                requestId: turn.requestId ?? null,
              },
              select: messageSelect,
            });
            written.push(toMessageRecord(row, options));
          } else {
            let position = last?.position ?? 0;
            for (const [index, message] of turn.messages.entries()) {
              position += 1;
              const row = await transaction.conversationMessage.create({
                data: {
                  conversationId,
                  position,
                  role: message.role === "user" ? "USER" : "ASSISTANT",
                  content: storableText(message.content),
                  ...(message.metadata ? { metadata: toJson(message.metadata) } : {}),
                  requestId: index === 0 ? turn.requestId ?? null : null,
                  createdAt: now,
                },
                select: messageSelect,
              });
              written.push(toMessageRecord(row, index === turn.messages.length - 1 && message.role === "assistant" ? options : []));
            }
          }
        }

        const conversation = await transaction.conversation.update({
          where: { conversationId, userId },
          data: {
            updatedAt: now,
            ...(current.autoTitle && turn.autoTitle
              ? { title: storableText(turn.autoTitle), autoTitle: false } : {}),
          },
          select: summarySelect,
        });
        turn.assertActive?.();
        return { conversation: toSummary(conversation), revision: expectedRevision + 1, messages: written };
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConversationConflictError();
      throw error;
    }
  }
}

export const conversationStore = new PrismaConversationStore();
