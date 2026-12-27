import { rateLimit } from "express-rate-limit";
import { RequestBudget, RequestCancelledError, RequestDeadlineError, SOFT_TARGET_MS } from "./budget.js";
import { Router } from "express";
import {
  requireAuthentication,
  requireTrustedOrigin,
} from "../auth/auth.middleware.js";
import {
  AiInvalidOutputError,
  AiServiceTimeoutError,
  PROMPT_VERSION,
} from "./ai.service.js";
import { aiChatService, StaleChoiceError } from "./ai-chat.service.js";
import { conversationStore } from "./conversation.store.js";
import { chatMessageSchema } from "./ai.validation.js";
import { z } from "zod";
import { ExpiredProposalError, InfeasibleProposalError, ProposalNotFoundError, StaleProposalError, UnknownConstraintAcknowledgementError, proposalService } from "./proposal.service.js";
import { createCorrelationId, logDiagnostic } from "./diagnostics.js";
import type { LocationResult } from "@gosmart/shared";

function logDevelopment(event: string, correlationId: string, details: Record<string, unknown>): void {
  logDiagnostic(correlationId, event, details);
}

function toLocationResult(location: {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  resultType: string;
}): LocationResult {
  return {
    id: location.id,
    label: location.label,
    latitude: location.latitude,
    longitude: location.longitude,
    resultType: location.resultType,
  };
}

export const aiRouter = Router();
const proposalParams = z.object({ proposalId: z.string().uuid() });
const proposalBody = z.object({
  revision: z.number().int().positive(),
  acknowledgeUnknownConstraints: z.boolean().optional(),
});

const limit = {
  windowMs: 60_000, standardHeaders: "draft-8" as const, legacyHeaders: false,
  message: { error: "Too many AI requests. Wait a minute and retry." },
};
const ipLimit = rateLimit({ ...limit, limit: 60 });
const userLimit = rateLimit({ ...limit, limit: 20, keyGenerator: req => req.authenticatedUser!.userId });
const active = new Set<string>();

aiRouter.post(
  "/chat",
  requireTrustedOrigin,
  requireAuthentication,
  ipLimit,
  userLimit,
  async (request, response) => {
    const parsed = chatMessageSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "Message must be between 1 and 2000 characters" });
      return;
    }

    const userId = request.authenticatedUser!.userId;
    if (active.has(userId) || active.size >= 8) {
      response.status(429).json({ error: "Planning is busy. Please retry shortly." });
      return;
    }
    active.add(userId);
    const budget = new RequestBudget();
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
      if (stream && response.headersSent) response.end(JSON.stringify({ status, body }) + "\n");
      else response.status(status).json(body);
    }
    const cancel = () => { if (!response.writableEnded) budget.cancel(); };
    response.once("close", cancel);
    try {
      const incomingLocation = parsed.data.currentLocation
        ? toLocationResult(parsed.data.currentLocation)
        : null;
      const locationStatus = parsed.data.locationStatus === "granted"
        ? "resolved"
        : parsed.data.locationStatus ?? null;
      const result = await aiChatService.chat(
        request.authenticatedSessionId!,
        request.authenticatedUser!.userId,
        parsed.data.message,
        incomingLocation,
        {
          budget,
          optionId: parsed.data.optionId,
          continuePlanning: parsed.data.continuePlanning ?? false,
          locationStatus,
          currentLocationCapturedAt: parsed.data.currentLocation?.capturedAt ?? null,
        },
      );
      budget.remaining();
      outcome = result.locationRequest ? "gps" : result.proposal?.feasibility === "infeasible" ? "conflict"
        : result.proposal ? "proposal" : result.clarificationQuestion ? "clarification"
        : budget.failure ?? (result.intent === "plan_trip" ? "fallback" : "reply");
      const destination = result.tripIntent.destination?.text;
      finish(200, {
        ...(destination && !result.proposal && !result.locationRequest ? { destinationQuery: destination } : {}),
        options: result.updatedState.choices?.map(choice => choice.option),
        message: result.message,
        intent: result.intent,
        tripIntent: result.tripIntent,
        clarificationQuestion: result.clarificationQuestion,
        proposal: result.proposal,
        locationRequest: result.locationRequest,
      });
    } catch (error) {
      if (error instanceof RequestCancelledError) {
        outcome = "cancelled";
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
      const previous = conversationStore.get(request.authenticatedSessionId!);
      finish(timedOut ? 504 : invalid ? 502 : 503, {
        error: timedOut ? "AI response timed out. Please try again."
          : invalid ? "AI returned an invalid response. Please try again."
          : "AI chat is temporarily unavailable. Please try again.",
        ...(previous.tripIntent.destination ? { destinationQuery: previous.tripIntent.destination.text } : {}),
      });
    } finally {
      active.delete(userId);
      response.off("close", cancel);
      budget.close();
      const latencyMs = Math.round(performance.now() - budget.started);
      const hits = budget.tools.filter(t => t.cached).length;
      const usage = budget.usage;
      logDevelopment("completed", budget.id, {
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
  },
);

aiRouter.post("/proposals/:proposalId/confirm", requireTrustedOrigin, requireAuthentication, async (request, response) => {
  const params = proposalParams.safeParse(request.params);
  const body = proposalBody.safeParse(request.body);
  if (!params.success || !body.success) return void response.status(400).json({ error: "Invalid proposal confirmation" });
  try {
    const result = await proposalService.confirm(request.authenticatedSessionId!, request.authenticatedUser!.userId, params.data.proposalId, body.data.revision, body.data.acknowledgeUnknownConstraints ?? false);
    logDevelopment("confirmation", createCorrelationId(), {});
    response.status(result.created ? 201 : 200).json({ trip: result.trip, proposalId: params.data.proposalId, revision: body.data.revision });
  } catch (error) {
    if (error instanceof ProposalNotFoundError) return void response.status(404).json({ error: "Pending proposal not found" });
    if (error instanceof StaleProposalError || error instanceof ExpiredProposalError) return void response.status(409).json({ error: "Proposal is stale or expired" });
    if (error instanceof InfeasibleProposalError) return void response.status(409).json({ error: "This proposal does not satisfy a required constraint" });
    if (error instanceof UnknownConstraintAcknowledgementError) return void response.status(409).json({ error: "Unverified constraints must be acknowledged before confirmation" });
    console.error("Proposal confirmation failed");
    response.status(503).json({ error: "Trip could not be saved" });
  }
});

aiRouter.post("/proposals/:proposalId/reject", requireTrustedOrigin, requireAuthentication, (request, response) => {
  const params = proposalParams.safeParse(request.params);
  const body = proposalBody.safeParse(request.body);
  if (!params.success || !body.success) return void response.status(400).json({ error: "Invalid proposal rejection" });
  try {
    proposalService.reject(request.authenticatedSessionId!, params.data.proposalId, body.data.revision);
    logDevelopment("rejection", createCorrelationId(), {});
    response.status(204).end();
  } catch (error) {
    if (error instanceof ProposalNotFoundError) return void response.status(404).json({ error: "Pending proposal not found" });
    if (error instanceof StaleProposalError) return void response.status(409).json({ error: "Proposal is stale" });
    response.status(503).json({ error: "Proposal could not be rejected" });
  }
});
