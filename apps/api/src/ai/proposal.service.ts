import type { CreateTripRequest, TripProposal } from "@gosmart/shared";
import { conversationStore } from "./conversation.store.js";
import { toolRegistry } from "./tool-registry.js";

export class ProposalNotFoundError extends Error {}
export class StaleProposalError extends Error {}
export class ExpiredProposalError extends Error {}

function tripRequest(proposal: TripProposal): CreateTripRequest {
  const locations = [proposal.origin, ...proposal.waypoints, proposal.destination];
  return {
    confirmationKey: proposal.proposalId,
    totalDistanceMeters: Math.round(proposal.totalDistanceMeters),
    estimatedDurationSeconds: Math.round(
      proposal.estimatedDrivingDurationSeconds + proposal.estimatedStopDurationSeconds,
    ),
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
  async confirm(sessionId: string, userId: string, proposalId: string, revision: number) {
    const state = conversationStore.get(sessionId);
    const proposal = state.proposal;
    if (!proposal || proposal.proposalId !== proposalId) throw new ProposalNotFoundError();
    if (proposal.revision !== revision) throw new StaleProposalError();
    if (Date.parse(proposal.expiresAt) <= Date.now()) throw new ExpiredProposalError();
    const result = await toolRegistry.execute("save_trip", tripRequest(proposal), {
      userId, canPersist: true,
    });
    if (!result.success) throw new Error("Proposal persistence failed");
    return { ...result.data as { trip: import("@gosmart/shared").SavedTrip; created: boolean }, proposal };
  }

  reject(sessionId: string, proposalId: string, revision: number): void {
    const state = conversationStore.get(sessionId);
    if (!state.proposal || state.proposal.proposalId !== proposalId) throw new ProposalNotFoundError();
    if (state.proposal.revision !== revision) throw new StaleProposalError();
    conversationStore.set(sessionId, { ...state, proposal: null });
  }
}

export const proposalService = new ProposalService();
