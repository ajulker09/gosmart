import { performance } from "node:perf_hooks";
import { Router } from "express";
import {
  requireAuthentication,
  requireTrustedOrigin,
} from "../auth/auth.middleware.js";
import {
  AiInvalidOutputError,
  AiServiceTimeoutError,
  getAiErrorDiagnostic,
} from "./ai.service.js";
import { aiChatService } from "./ai-chat.service.js";
import { conversationStore } from "./conversation.store.js";
import { chatMessageSchema } from "./ai.validation.js";
import { z } from "zod";
import { ExpiredProposalError, ProposalNotFoundError, StaleProposalError, proposalService } from "./proposal.service.js";

function shouldLogMessageContent(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test";
}

function logDevelopment(event: string, details: Record<string, unknown>): void {
  if (shouldLogMessageContent()) {
    console.info(`[AI chat] ${event}\n${JSON.stringify(details, null, 2)}`);
  }
}

export const aiRouter = Router();
const proposalParams = z.object({ proposalId: z.string().uuid() });
const proposalBody = z.object({ revision: z.number().int().positive() });

aiRouter.post(
  "/chat",
  requireTrustedOrigin,
  requireAuthentication,
  async (request, response) => {
    const parsed = chatMessageSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "Message must be between 1 and 2000 characters" });
      return;
    }

    const startedAt = performance.now();
    logDevelopment("received", {
      message: parsed.data.message,
      previousTripIntent: conversationStore.get(request.authenticatedSessionId!).tripIntent,
    });

    try {
      const result = await aiChatService.chat(
        request.authenticatedSessionId!,
        request.authenticatedUser!.userId,
        parsed.data.message,
        parsed.data.currentLocation ?? null,
      );
      logDevelopment("completed", {
        status: 200,
        previousTripIntent: result.previousTripIntent,
        extractedIntent: result.extraction,
        updatedTripState: result.tripIntent,
        clarificationQuestion: result.clarificationQuestion,
        response: result.message,
        latencyMs: Math.round(performance.now() - startedAt),
        tokenUsage: result.usage,
        executionPlan: result.orchestration?.plan ?? null,
        toolTraces: result.orchestration?.traces ?? null,
        proposal: result.proposal,
      });
      response.json({
        message: result.message,
        intent: result.intent,
        tripIntent: result.tripIntent,
        clarificationQuestion: result.clarificationQuestion,
        proposal: result.proposal,
      });
    } catch (error) {
      const timedOut = error instanceof AiServiceTimeoutError;
      const invalidOutput = error instanceof AiInvalidOutputError;
      const status = timedOut ? 504 : invalidOutput ? 502 : 503;
      logDevelopment("failed", {
        status,
        latencyMs: Math.round(performance.now() - startedAt),
        error: getAiErrorDiagnostic(error),
      });
      console.error(timedOut ? "OpenAI request timed out" : "OpenAI request failed");
      response.status(status).json({
        error: timedOut
          ? "AI response timed out. Please try again."
          : invalidOutput
            ? "AI returned an invalid response. Please try again."
          : "AI chat is temporarily unavailable. Please try again.",
      });
    }
  },
);

aiRouter.post("/proposals/:proposalId/confirm", requireTrustedOrigin, requireAuthentication, async (request, response) => {
  const params = proposalParams.safeParse(request.params);
  const body = proposalBody.safeParse(request.body);
  if (!params.success || !body.success) return void response.status(400).json({ error: "Invalid proposal confirmation" });
  try {
    const result = await proposalService.confirm(request.authenticatedSessionId!, request.authenticatedUser!.userId, params.data.proposalId, body.data.revision);
    logDevelopment("confirmation", { proposalId: params.data.proposalId, revision: body.data.revision, created: result.created, tripId: result.trip.tripId });
    response.status(result.created ? 201 : 200).json({ trip: result.trip, proposalId: params.data.proposalId, revision: body.data.revision });
  } catch (error) {
    if (error instanceof ProposalNotFoundError) return void response.status(404).json({ error: "Pending proposal not found" });
    if (error instanceof StaleProposalError || error instanceof ExpiredProposalError) return void response.status(409).json({ error: "Proposal is stale or expired" });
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
    logDevelopment("rejection", { proposalId: params.data.proposalId, revision: body.data.revision });
    response.status(204).end();
  } catch (error) {
    if (error instanceof ProposalNotFoundError) return void response.status(404).json({ error: "Pending proposal not found" });
    if (error instanceof StaleProposalError) return void response.status(409).json({ error: "Proposal is stale" });
    response.status(503).json({ error: "Proposal could not be rejected" });
  }
});
