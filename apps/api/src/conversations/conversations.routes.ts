import type { ConversationProposalResponse, ConversationResponse, ConversationRevisionResponse, LocationResult } from "@gosmart/shared";
import { Router, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { aiChatService, StaleChoiceError } from "../ai/ai-chat.service.js";
import { AiInvalidOutputError, AiServiceTimeoutError, PROMPT_VERSION } from "../ai/ai.service.js";
import { RequestBudget, RequestCancelledError, RequestDeadlineError, SOFT_TARGET_MS } from "../ai/budget.js";
import { ConversationConflictError, ConversationNotFoundError } from "../ai/conversation.store.js";
import { createCorrelationId, logDiagnostic } from "../ai/diagnostics.js";
import {
  ExpiredProposalError, InfeasibleProposalError, ProposalNotFoundError, StaleProposalError,
  UnknownConstraintAcknowledgementError, proposalService,
} from "../ai/proposal.service.js";
import { requireAuthentication, requireTrustedOrigin } from "../auth/auth.middleware.js";
import { conversationsService, InvalidCursorError } from "./conversations.service.js";
import {
  conversationIdSchema, conversationTurnSchema, earlierMessagesSchema, listConversationsSchema,
  proposalBodySchema, proposalParamsSchema, renameConversationSchema,
} from "./conversations.validation.js";

const conflict = { error: "This conversation has changed. Reload it and try again.", code: "conversation_conflict" };
const notFound = { error: "Conversation not found" };

function fail(response: Response, error: unknown, operation: string): void {
  if (error instanceof ConversationNotFoundError) return void response.status(404).json(notFound);
  if (error instanceof ConversationConflictError) return void response.status(409).json(conflict);
  console.error(`Conversation ${operation} failed`);
  response.status(503).json({ error: "Conversations are temporarily unavailable" });
}

function parseId(value: unknown, response: Response): string | null {
  const parsed = conversationIdSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  response.status(400).json({ error: "Invalid conversation identifier" });
  return null;
}

export const conversationsRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many conversation requests" },
});

const chatLimit = {
  windowMs: 60_000, standardHeaders: "draft-8" as const, legacyHeaders: false,
  message: { error: "Too many AI requests. Wait a minute and retry." },
};
export const chatIpLimit = rateLimit({ ...chatLimit, limit: 60 });
const chatUserLimit = rateLimit({ ...chatLimit, limit: 20, keyGenerator: req => req.authenticatedUser!.userId });

const MAX_ACTIVE_TURNS = 8;
const MAX_ACTIVE_TURNS_PER_USER = 2;
/** conversationId -> userId for turns currently running in this process. */
const activeTurns = new Map<string, string>();

function canStartTurn(userId: string, conversationId: string): boolean {
  if (activeTurns.has(conversationId) || activeTurns.size >= MAX_ACTIVE_TURNS) return false;
  let owned = 0;
  for (const owner of activeTurns.values()) if (owner === userId) owned += 1;
  return owned < MAX_ACTIVE_TURNS_PER_USER;
}

function toLocationResult(location: LocationResult): LocationResult {
  return {
    id: location.id,
    label: location.label,
    latitude: location.latitude,
    longitude: location.longitude,
    resultType: location.resultType,
  };
}

export const conversationsRouter = Router();
conversationsRouter.use(requireAuthentication);

conversationsRouter.get("/", conversationsRateLimit, async (request, response) => {
  const parsed = listConversationsSchema.safeParse(request.query);
  if (!parsed.success) return void response.status(400).json({ error: "Invalid conversation list request" });
  try {
    response.json(await conversationsService.list(request.authenticatedUser!.userId, parsed.data.limit, parsed.data.cursor));
  } catch (error) {
    if (error instanceof InvalidCursorError) return void response.status(400).json({ error: "Invalid conversation cursor" });
    fail(response, error, "list");
  }
});

conversationsRouter.post("/", conversationsRateLimit, requireTrustedOrigin, async (request, response) => {
  try {
    response.status(201).json(await conversationsService.create(request.authenticatedUser!.userId));
  } catch (error) {
    fail(response, error, "creation");
  }
});

conversationsRouter.get("/:id", conversationsRateLimit, async (request, response) => {
  const id = parseId(request.params.id, response);
  if (!id) return;
  try {
    response.json(await conversationsService.get(request.authenticatedUser!.userId, id));
  } catch (error) {
    fail(response, error, "lookup");
  }
});

conversationsRouter.get("/:id/messages", conversationsRateLimit, async (request, response) => {
  const id = parseId(request.params.id, response);
  if (!id) return;
  const parsed = earlierMessagesSchema.safeParse(request.query);
  if (!parsed.success) return void response.status(400).json({ error: "Invalid message position" });
  try {
    response.json(await conversationsService.earlierMessages(request.authenticatedUser!.userId, id, parsed.data.before));
  } catch (error) {
    fail(response, error, "history lookup");
  }
});

conversationsRouter.patch("/:id", conversationsRateLimit, requireTrustedOrigin, async (request, response) => {
  const id = parseId(request.params.id, response);
  if (!id) return;
  const parsed = renameConversationSchema.safeParse(request.body);
  if (!parsed.success) return void response.status(400).json({ error: "Title must be between 1 and 80 characters" });
  try {
    const body: ConversationResponse = {
      conversation: await conversationsService.rename(request.authenticatedUser!.userId, id, parsed.data.title),
    };
    response.json(body);
  } catch (error) {
    fail(response, error, "rename");
  }
});

conversationsRouter.delete("/:id", conversationsRateLimit, requireTrustedOrigin, async (request, response) => {
  const id = parseId(request.params.id, response);
  if (!id) return;
  try {
    await conversationsService.delete(request.authenticatedUser!.userId, id);
    response.status(204).end();
  } catch (error) {
    fail(response, error, "deletion");
  }
});

conversationsRouter.post("/:id/messages", requireTrustedOrigin, chatIpLimit, chatUserLimit, async (request, response) => {
  const id = parseId(request.params.id, response);
  if (!id) return;
  const parsed = conversationTurnSchema.safeParse(request.body);
  if (!parsed.success) {
    const invalidMessage = parsed.error.issues.some(issue => issue.path[0] === "message");
    response.status(400).json({
      error: invalidMessage ? "Message must be between 1 and 2000 characters" : "Invalid conversation message",
    });
    return;
  }

  const userId = request.authenticatedUser!.userId;
  const { expectedRevision, requestId } = parsed.data;
  const budget = new RequestBudget();
  const cancel = () => { if (!response.writableEnded) budget.cancel(); };
  response.once("close", cancel);
  if (response.destroyed) budget.cancel();

  const release = () => {
    response.off("close", cancel);
    budget.close();
  };
  try {
    await conversationsService.authorize(userId, id);
  } catch (error) {
    release();
    return fail(response, error, "turn preparation");
  }
  if (!canStartTurn(userId, id)) {
    release();
    response.status(429).json({ error: "Planning is busy. Please retry shortly." });
    return;
  }
  activeTurns.set(id, userId);

  let prepared;
  try {
    prepared = await aiChatService.prepare(userId, id, expectedRevision, requestId);
  } catch (error) {
    activeTurns.delete(id);
    release();
    return fail(response, error, "turn preparation");
  }

  const destinationQuery = prepared.state.draft.destination?.query;
  let outcome = "error";
  const stream = request.get("Accept") === "application/x-ndjson";
  if (stream) {
    response.set({
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store",
      "X-Planning-Timeout-Ms": String(budget.durationMs),
    });
    budget.onProgress = phase => {
      if (!response.destroyed) response.write(JSON.stringify({ phase }) + "\n");
    };
  }
  function finish(status: number, body: object) {
    if (stream) response.status(response.headersSent ? 200 : status).end(JSON.stringify({ status, body }) + "\n");
    else response.status(status).json(body);
  }
  try {
    const incomingLocation = parsed.data.currentLocation ? toLocationResult(parsed.data.currentLocation) : null;
    const locationStatus = parsed.data.locationStatus === "granted"
      ? "resolved"
      : parsed.data.locationStatus ?? null;
    const result = await aiChatService.chat(id, userId, parsed.data.message, incomingLocation, {
      budget,
      prepared,
      expectedRevision,
      requestId,
      optionId: parsed.data.optionId,
      continuePlanning: parsed.data.continuePlanning ?? false,
      locationStatus,
      currentLocationCapturedAt: parsed.data.currentLocation?.capturedAt ?? null,
    });
    outcome = result.locationRequest ? "gps" : result.proposal?.feasibility === "infeasible" ? "conflict"
      : result.proposal ? "proposal" : result.clarificationQuestion ? "clarification"
      : budget.failure ?? (result.intent === "plan_trip" ? "fallback" : "reply");
    finish(200, result);
  } catch (error) {
    if (error instanceof RequestCancelledError) {
      outcome = "cancelled";
      return;
    }
    if (error instanceof ConversationConflictError) {
      outcome = "conversation_conflict";
      finish(409, conflict);
      return;
    }
    if (error instanceof ConversationNotFoundError) {
      outcome = "not_found";
      finish(404, notFound);
      return;
    }
    if (error instanceof StaleChoiceError) {
      outcome = "stale_choice";
      finish(409, { error: "That choice has expired. Please use the latest options or type your answer." });
      return;
    }
    const timedOut = error instanceof AiServiceTimeoutError || error instanceof RequestDeadlineError;
    const invalid = error instanceof AiInvalidOutputError || error instanceof z.ZodError;
    outcome = timedOut ? "timeout" : invalid ? "invalid_output" : "unavailable";
    finish(timedOut ? 504 : invalid ? 502 : 503, {
      error: timedOut ? "AI response timed out. Please try again."
        : invalid ? "AI returned an invalid response. Please try again."
        : "AI chat is temporarily unavailable. Please try again.",
      ...(destinationQuery ? { destinationQuery } : {}),
    });
  } finally {
    activeTurns.delete(id);
    response.off("close", cancel);
    budget.close();
    const latencyMs = Math.round(performance.now() - budget.started);
    const hits = budget.tools.filter(t => t.cached).length;
    const usage = budget.usage;
    logDiagnostic(budget.id, "completed", {
      model: budget.model || process.env.OPENAI_MODEL, promptVersion: PROMPT_VERSION,
      latencyMs, firstProgressMs: budget.firstProgressMs, exceededTarget: latencyMs > SOFT_TARGET_MS, firstUsefulMs: outcome === "cancelled" ? null : latencyMs,
      models: budget.models, modelCalls: budget.models.length, tools: budget.tools,
      toolCalls: budget.tools.length - hits, cacheHits: hits, cacheMisses: budget.tools.length - hits,
      constraintMs: budget.constraintMs, tokenUsage: usage, replans: budget.replans,
      retries: budget.tools.filter((tool, index) => !tool.cached && budget.tools.slice(0, index)
        .some(previous => previous.name === tool.name && previous.outcome !== "success")).length,
      cancelled: outcome === "cancelled", timedOut: outcome === "timeout" || outcome === "AiServiceTimeoutError",
      outcome, estimatedUsd: budget.model === "gpt-5.4-mini"
        ? (usage.inputTokens * 0.75 + usage.outputTokens * 4.5) / 1_000_000 : null,
    });
  }
});

conversationsRouter.post("/:id/proposals/:proposalId/confirm", conversationsRateLimit, requireTrustedOrigin, async (request, response) => {
  const params = proposalParamsSchema.safeParse(request.params);
  const body = proposalBodySchema.safeParse(request.body);
  if (!params.success || !body.success) return void response.status(400).json({ error: "Invalid proposal confirmation" });
  try {
    const result = await proposalService.confirm(
      params.data.id, request.authenticatedUser!.userId, params.data.proposalId,
      body.data.revision, body.data.acknowledgeUnknownConstraints ?? false,
    );
    logDiagnostic(createCorrelationId(), "confirmation", {});
    const payload: ConversationProposalResponse = {
      trip: result.trip, proposalId: params.data.proposalId, revision: body.data.revision,
      conversationRevision: result.conversationRevision,
    };
    response.status(result.created ? 201 : 200).json(payload);
  } catch (error) {
    if (error instanceof ConversationNotFoundError) return void response.status(404).json(notFound);
    if (error instanceof ConversationConflictError) return void response.status(409).json(conflict);
    if (error instanceof ProposalNotFoundError) return void response.status(404).json({ error: "Pending proposal not found" });
    if (error instanceof StaleProposalError || error instanceof ExpiredProposalError) return void response.status(409).json({ error: "Proposal is stale or expired" });
    if (error instanceof InfeasibleProposalError) return void response.status(409).json({ error: "This proposal does not satisfy a required constraint" });
    if (error instanceof UnknownConstraintAcknowledgementError) return void response.status(409).json({ error: "Unverified constraints must be acknowledged before confirmation" });
    console.error("Proposal confirmation failed");
    response.status(503).json({ error: "Trip could not be saved" });
  }
});

conversationsRouter.post("/:id/proposals/:proposalId/reject", conversationsRateLimit, requireTrustedOrigin, async (request, response) => {
  const params = proposalParamsSchema.safeParse(request.params);
  const body = proposalBodySchema.safeParse(request.body);
  if (!params.success || !body.success) return void response.status(400).json({ error: "Invalid proposal rejection" });
  try {
    const payload: ConversationRevisionResponse = {
      conversationRevision: await proposalService.reject(
        params.data.id, request.authenticatedUser!.userId, params.data.proposalId, body.data.revision,
      ),
    };
    logDiagnostic(createCorrelationId(), "rejection", {});
    response.json(payload);
  } catch (error) {
    if (error instanceof ConversationNotFoundError) return void response.status(404).json(notFound);
    if (error instanceof ConversationConflictError) return void response.status(409).json(conflict);
    if (error instanceof ProposalNotFoundError) return void response.status(404).json({ error: "Pending proposal not found" });
    if (error instanceof StaleProposalError) return void response.status(409).json({ error: "Proposal is stale" });
    console.error("Proposal rejection failed");
    response.status(503).json({ error: "Proposal could not be rejected" });
  }
});
