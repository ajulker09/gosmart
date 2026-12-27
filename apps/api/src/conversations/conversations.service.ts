import type {
  ClarificationOption, ConversationDetail, ConversationListResponse, ConversationMessagesResponse,
  ConversationStatus, ConversationSummary, SavedTrip,
} from "@gosmart/shared";
import { canPropose } from "../ai/agent-tools.js";
import {
  CONVERSATION_SCHEMA_VERSION, ConversationNotFoundError, createEmptyConversationState,
  decodeConversationState, encodeConversationState, messageSelect, summarySelect,
  toMessageRecord, toSummary, type ConversationState,
} from "../ai/conversation.store.js";
import { draftSummary, isProposalChoice } from "../ai/draft.js";
import { getPrismaClient } from "../database.js";
import { TripNotFoundError, tripsService } from "../trips/trips.service.js";
import { cursorSchema } from "./conversations.validation.js";

const MESSAGE_PAGE = 100;

export class InvalidCursorError extends Error {}

function encodeCursor(row: { updatedAt: Date; conversationId: string }): string {
  return Buffer.from(JSON.stringify([row.updatedAt.toISOString(), row.conversationId])).toString("base64url");
}

function decodeCursor(cursor: string) {
  try {
    const [updatedAt, conversationId] = cursorSchema.parse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
    return { updatedAt: new Date(updatedAt), conversationId };
  } catch {
    throw new InvalidCursorError();
  }
}

function restore(state: ConversationState) {
  let status: ConversationStatus = state.status === "planning" ? "idle" : state.status;
  let proposal = null;
  let proposalExpired = false;
  let choices = state.choices;
  if (status === "confirmed") {
    choices = [];
  } else if (state.proposal) {
    if (status === "proposed" && canPropose(state, true)) {
      proposal = state.proposal;
    } else {
      proposalExpired = true;
      status = "idle";
      choices = choices.filter(choice => !isProposalChoice(choice));
    }
  } else if (status === "proposed") {
    status = "idle";
    choices = choices.filter(choice => !isProposalChoice(choice));
  }
  const options: ClarificationOption[] = choices.map(choice => choice.option);
  return { status, proposal, proposalExpired, options };
}

async function confirmedTrip(userId: string, state: ConversationState): Promise<SavedTrip | null> {
  const tripId = state.confirmedTripIds.at(-1);
  if (state.status !== "confirmed" || !tripId) return null;
  try {
    return await tripsService.get(userId, tripId);
  } catch (error) {
    if (error instanceof TripNotFoundError) return null;
    throw error;
  }
}

async function detail(
  userId: string, conversation: ConversationSummary, revision: number, state: ConversationState,
  messages: ConversationDetail["messages"], hasEarlierMessages: boolean,
): Promise<ConversationDetail> {
  const { status, proposal, proposalExpired } = restore(state);
  const destination = state.draft.destination;
  return {
    conversation,
    revision,
    messages,
    hasEarlierMessages,
    status,
    tripIntent: draftSummary(state),
    clarificationQuestion: state.pending?.question ?? null,
    proposal,
    proposalExpired,
    confirmedTrip: await confirmedTrip(userId, state),
    ...(destination && !proposal && status !== "confirmed" ? { destinationQuery: destination.query } : {}),
  };
}

export const conversationsService = {
  async list(userId: string, limit: number, cursor?: string): Promise<ConversationListResponse> {
    const after = cursor === undefined ? null : decodeCursor(cursor);
    const rows = await getPrismaClient().conversation.findMany({
      where: {
        userId,
        ...(after ? {
          OR: [
            { updatedAt: { lt: after.updatedAt } },
            { updatedAt: after.updatedAt, conversationId: { lt: after.conversationId } },
          ],
        } : {}),
      },
      orderBy: [{ updatedAt: "desc" }, { conversationId: "desc" }],
      take: limit + 1,
      select: summarySelect,
    });
    const page = rows.slice(0, limit);
    return {
      conversations: page.map(toSummary),
      nextCursor: rows.length > limit ? encodeCursor(page.at(-1)!) : null,
    };
  },

  async create(userId: string): Promise<ConversationDetail> {
    const state = createEmptyConversationState();
    const now = new Date();
    const row = await getPrismaClient().conversation.create({
      data: {
        userId,
        title: "New chat",
        createdAt: now,
        updatedAt: now,
        state: {
          create: {
            state: encodeConversationState(state),
            schemaVersion: CONVERSATION_SCHEMA_VERSION,
            revision: 0,
            updatedAt: now,
          },
        },
      },
      select: summarySelect,
    });
    return detail(userId, toSummary(row), 0, state, [], false);
  },

  async get(userId: string, conversationId: string): Promise<ConversationDetail> {
    const row = await getPrismaClient().$transaction(transaction => transaction.conversation.findFirst({
      where: { conversationId, userId },
      select: {
        ...summarySelect,
        state: { select: { state: true, schemaVersion: true, revision: true } },
        messages: { orderBy: { position: "desc" }, take: MESSAGE_PAGE + 1, select: messageSelect },
      },
    }), { isolationLevel: "RepeatableRead" });
    if (!row?.state) throw new ConversationNotFoundError();
    const state = decodeConversationState(row.state.state, row.state.schemaVersion);
    const { options } = restore(state);
    const page = row.messages.slice(0, MESSAGE_PAGE);
    const latestAssistant = page.find(message => message.role === "ASSISTANT");
    const messages = page.reverse().map(message =>
      toMessageRecord(message, message === latestAssistant ? options : []));
    return detail(userId, toSummary(row), row.state.revision, state, messages, row.messages.length > MESSAGE_PAGE);
  },

  async earlierMessages(userId: string, conversationId: string, before: number): Promise<ConversationMessagesResponse> {
    const row = await getPrismaClient().conversation.findFirst({
      where: { conversationId, userId },
      select: {
        messages: {
          where: { position: { lt: before } },
          orderBy: { position: "desc" },
          take: MESSAGE_PAGE + 1,
          select: messageSelect,
        },
      },
    });
    if (!row) throw new ConversationNotFoundError();
    return {
      messages: row.messages.slice(0, MESSAGE_PAGE).reverse().map(message => toMessageRecord(message)),
      hasEarlierMessages: row.messages.length > MESSAGE_PAGE,
    };
  },

  async rename(userId: string, conversationId: string, title: string): Promise<ConversationSummary> {
    const [row] = await getPrismaClient().conversation.updateManyAndReturn({
      where: { conversationId, userId },
      data: { title, autoTitle: false },
      select: summarySelect,
    });
    if (!row) throw new ConversationNotFoundError();
    return toSummary(row);
  },

  async authorize(userId: string, conversationId: string): Promise<void> {
    const row = await getPrismaClient().conversation.findFirst({
      where: { conversationId, userId },
      select: { conversationId: true },
    });
    if (!row) throw new ConversationNotFoundError();
  },

  async delete(userId: string, conversationId: string): Promise<void> {
    const result = await getPrismaClient().conversation.deleteMany({ where: { conversationId, userId } });
    if (!result.count) throw new ConversationNotFoundError();
  },
};
