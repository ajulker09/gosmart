import type { CreateTripRequest, TripProposal } from "@gosmart/shared";
import { conversationStore } from "./conversation.store.js";
import { toolRegistry } from "./tool-registry.js";

export class ProposalNotFoundError extends Error {}
export class StaleProposalError extends Error {}
export class ExpiredProposalError extends Error {}
export class InfeasibleProposalError extends Error {}
export class UnknownConstraintAcknowledgementError extends Error {}

function tripRequest(proposal: TripProposal): CreateTripRequest {
  const locations = [proposal.origin, ...proposal.waypoints, proposal.destination];
  return {
    confirmationKey: proposal.proposalId,
    totalDistanceMeters: Math.round(proposal.totalDistanceMeters),
    estimatedDurationSeconds: Math.round(
      proposal.estimatedTripDurationSeconds ??
      (proposal.estimatedDrivingDurationSeconds + proposal.estimatedStopDurationSeconds),
    ),
    ...(proposal.constraintEvaluations
      ? {
          arrivalDeadline: proposal.arrivalDeadlineAt ?? undefined,
          constraints: {
            evaluations: proposal.constraintEvaluations,
            feasibility: proposal.feasibility ?? "feasible",
            departureAt: proposal.departureAt ?? null,
            estimatedArrivalAt: proposal.estimatedArrivalAt ?? null,
            timezone: proposal.timezone ?? null,
            detourDistanceMeters: proposal.detourDistanceMeters ?? null,
            detourDurationSeconds: proposal.detourDurationSeconds ?? null,
          },
        }
      : {}),
    stops: locations.map((location, index) => ({
      type: index === 0 ? "ORIGIN" : index === locations.length - 1 ? "DESTINATION" : "WAYPOINT",
      name: location.name ?? location.label,
      address: location.label,
      latitude: location.latitude,
      longitude: location.longitude,
      providerPlaceId: location.id,
      estimatedDurationSeconds: location.estimatedStopDurationSeconds,
    })),
  };
}

export class ProposalService {
  async confirm(
    sessionId: string,
    userId: string,
    proposalId: string,
    revision: number,
    acknowledgeUnknownConstraints = false,
  ) {
    const state = conversationStore.get(sessionId);
    const proposal = state.proposal;
    if (!proposal || proposal.proposalId !== proposalId) throw new ProposalNotFoundError();
    if (proposal.revision !== revision) throw new StaleProposalError();
    if (Date.parse(proposal.expiresAt) <= Date.now()) throw new ExpiredProposalError();
    if (proposal.feasibility === "infeasible" || proposal.canConfirm === false && proposal.feasibility !== "unknown") {
      throw new InfeasibleProposalError();
    }
    if (proposal.requiresUnknownAcknowledgement && !acknowledgeUnknownConstraints) {
      throw new UnknownConstraintAcknowledgementError();
    }
    const result = await toolRegistry.execute("save_trip", tripRequest(proposal), {
      userId, canPersist: true,
    });
    if (!result.success) throw new Error("Proposal persistence failed");
    const latest = conversationStore.get(sessionId);
    if (latest.proposal?.proposalId === proposalId && latest.proposal.revision === revision) {
      conversationStore.set(sessionId, { ...latest, choices: [], status: "confirmed" });
    }
    return { ...result.data as { trip: import("@gosmart/shared").SavedTrip; created: boolean }, proposal };
  }

  reject(sessionId: string, proposalId: string, revision: number): void {
    const state = conversationStore.get(sessionId);
    if (!state.proposal || state.proposal.proposalId !== proposalId) throw new ProposalNotFoundError();
    if (state.proposal.revision !== revision) throw new StaleProposalError();
    conversationStore.set(sessionId, { ...state, proposal: null, choices: [], alternatives: [], status: "idle" });
  }
}

export const proposalService = new ProposalService();
