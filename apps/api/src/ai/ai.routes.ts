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
    const correlationId = createCorrelationId();
    const previous = conversationStore.get(request.authenticatedSessionId!);
    logDevelopment("received", correlationId, {
      message: parsed.data.message,
      previousTripIntent: previous.tripIntent,
      pendingClarification: previous.pendingClarification,
      storedLocations: previous.locations,
      currentLocationStatus: previous.currentLocationStatus,
      continuePlanning: parsed.data.continuePlanning ?? false,
      locationStatus: parsed.data.locationStatus ?? null,
    });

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
          continuePlanning: parsed.data.continuePlanning ?? false,
          locationStatus,
          currentLocationCapturedAt: parsed.data.currentLocation?.capturedAt ?? null,
        },
      );
      const traces = result.orchestration?.traces ?? [];
      logDevelopment("completed", correlationId, {
        status: 200,
        previousTripIntent: result.previousTripIntent,
        extractedIntent: result.extraction,
        currentLocationRequest: result.locationRequest,
        currentLocationStatus: result.updatedState.currentLocationStatus,
        pendingClarification: result.updatedState.pendingClarification,
        storedLocations: result.updatedState.locations,
        candidateSelection: result.extraction.candidateSelection,
        resolvedCoordinates: result.updatedState.locations
          .filter((location) => location.selected)
          .map((location) => ({
            field: location.field,
            id: location.selected?.id,
            latitude: location.selected?.latitude,
            longitude: location.selected?.longitude,
          })),
        updatedTripState: result.tripIntent,
        clarificationQuestion: result.clarificationQuestion,
        reusedToolCalls: traces.filter((trace) => trace.reused).length,
        newToolCalls: traces.filter((trace) => !trace.reused).length,
        repeatedCallPrevention: traces.filter((trace) => trace.reused).map((trace) => trace.tool),
        executionPlan: result.orchestration?.plan ?? null,
        toolTraces: traces,
        llmPlan: result.orchestration?.llmPlan ?? null,
        planFailures: result.orchestration?.planFailures ?? [],
        replanAttempts: result.orchestration?.replanAttempts ?? 0,
        extractedConstraints: result.tripIntent.constraints,
        constraintDiagnostics: result.orchestration?.constraintDiagnostics ?? null,
        proposalFeasibility: result.proposal?.feasibility ?? null,
        recoveryAttempts: (result.orchestration?.replanAttempts ?? 0) + traces.filter((trace) => !trace.result.success).length,
        proposal: result.proposal,
        failureReason: result.proposal || result.locationRequest || result.clarificationQuestion
          ? null
          : result.message,
        response: result.message,
        latencyMs: Math.round(performance.now() - startedAt),
        tokenUsage: result.usage,
      });
      response.json({
        message: result.message,
        intent: result.intent,
        tripIntent: result.tripIntent,
        clarificationQuestion: result.clarificationQuestion,
        proposal: result.proposal,
        locationRequest: result.locationRequest,
      });
    } catch (error) {
      const timedOut = error instanceof AiServiceTimeoutError;
      const invalidOutput = error instanceof AiInvalidOutputError;
      const status = timedOut ? 504 : invalidOutput ? 502 : 503;
      logDevelopment("failed", correlationId, {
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
    const result = await proposalService.confirm(request.authenticatedSessionId!, request.authenticatedUser!.userId, params.data.proposalId, body.data.revision, body.data.acknowledgeUnknownConstraints ?? false);
    logDevelopment("confirmation", createCorrelationId(), { proposalId: params.data.proposalId, revision: body.data.revision, created: result.created, tripId: result.trip.tripId });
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
    logDevelopment("rejection", createCorrelationId(), { proposalId: params.data.proposalId, revision: body.data.revision });
    response.status(204).end();
  } catch (error) {
    if (error instanceof ProposalNotFoundError) return void response.status(404).json({ error: "Pending proposal not found" });
    if (error instanceof StaleProposalError) return void response.status(409).json({ error: "Proposal is stale" });
    response.status(503).json({ error: "Proposal could not be rejected" });
  }
});
