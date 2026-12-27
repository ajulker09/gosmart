import { CONVERSATION_TITLE_MAX_LENGTH } from "@gosmart/shared";
import { z } from "zod";
import { chatMessageSchema } from "../ai/ai.validation.js";

const MAX_INT = 2_147_483_647;
const uuid = z.string().uuid().transform(value => value.toLowerCase());
const queryInteger = (max: number) => z.string().regex(/^\d{1,10}$/).transform(Number)
  .pipe(z.number().int().min(1).max(max));

export const conversationIdSchema = uuid;

export const listConversationsSchema = z.object({
  cursor: z.string().min(1).max(200).optional(),
  limit: queryInteger(50).default(30),
});

export const cursorSchema = z.tuple([z.iso.datetime(), z.string().uuid()]);

export const earlierMessagesSchema = z.object({ before: queryInteger(MAX_INT) });

export const renameConversationSchema = z.object({
  title: z.string().trim().min(1).max(CONVERSATION_TITLE_MAX_LENGTH)
    .refine(value => !value.includes("\u0000")),
});

export const conversationTurnSchema = chatMessageSchema.extend({
  expectedRevision: z.number().int().min(0).max(MAX_INT - 1),
  requestId: uuid,
});

export const proposalParamsSchema = z.object({ id: uuid, proposalId: z.string().uuid() });

export const proposalBodySchema = z.object({
  revision: z.number().int().positive(),
  acknowledgeUnknownConstraints: z.boolean().optional(),
});
