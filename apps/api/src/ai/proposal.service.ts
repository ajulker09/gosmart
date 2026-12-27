import type { CreateTripRequest, SavedTrip, TripProposal } from "@gosmart/shared";
import {
  ConversationConflictError, conversationStore, MAX_CONFIRMED_TRIPS, type ConversationStore,
} from "./conversation.store.js";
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
  constructor(private readonly store: ConversationStore = conversationStore) {}

  async confirm(
    conversationId: string,
    userId: string,
    proposalId: string,
    revision: number,
    acknowledgeUnknownConstraints = false,
  ) {
    let loaded = await this.store.load(userId, conversationId);
    const { state } = loaded;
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
    const saved = result.data as { trip: SavedTrip; created: boolean };
    const { tripId } = saved.trip;
    for (let attempt = 0; ; attempt++) {
      const latest = loaded.state;
      const current = latest.proposal?.proposalId === proposalId && latest.proposal.revision === revision;
      const recorded = latest.confirmedTripIds.includes(tripId);
      if (recorded && (!current || latest.status === "confirmed" && latest.choices.length === 0)) {
        return { ...saved, proposal, conversationRevision: loaded.revision };
      }
      const next = {
        ...latest,
        confirmedTripIds: [...latest.confirmedTripIds.filter(id => id !== tripId), tripId].slice(-MAX_CONFIRMED_TRIPS),
        ...(current ? { choices: [], status: "confirmed" as const } : {}),
      };
      try {
        const committed = await this.store.commit(userId, conversationId, loaded.revision, next, { messages: [] });
        return { ...saved, proposal, conversationRevision: committed.revision };
      } catch (error) {
        if (!(error instanceof ConversationConflictError) || attempt >= 4) throw error;
        loaded = await this.store.load(userId, conversationId);
      }
    }
  }

  async reject(conversationId: string, userId: string, proposalId: string, revision: number): Promise<number> {
    const loaded = await this.store.load(userId, conversationId);
    const { state } = loaded;
    if (!state.proposal || state.proposal.proposalId !== proposalId) throw new ProposalNotFoundError();
    if (state.proposal.revision !== revision || state.status === "confirmed") throw new StaleProposalError();
    const committed = await this.store.commit(userId, conversationId, loaded.revision, {
      ...state, proposal: null, choices: [], alternatives: [], status: "idle",
    }, { messages: [] });
    return committed.revision;
  }
}

export const proposalService = new ProposalService();
