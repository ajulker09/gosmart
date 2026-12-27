import request from "supertest";
import { describe, expect, it } from "vitest";
import type { TripProposal } from "@gosmart/shared";
import { app } from "../src/app.js";
import { getPrismaClient } from "../src/database.js";
import { conversationStore, createEmptyConversationState } from "../src/ai/conversation.store.js";

const origin = { id: "origin", label: "Origin", latitude: 47.5, longitude: -52.7, resultType: "verified", estimatedStopDurationSeconds: 0 };
const destination = { id: "destination", label: "Destination", latitude: 47.6, longitude: -52.8, resultType: "verified", estimatedStopDurationSeconds: 0 };
function proposal(revision = 1): TripProposal { return {
  proposalId: "10000000-0000-4000-8000-000000000001", revision,
  expiresAt: new Date(Date.now() + 60_000).toISOString(), origin, destination, waypoints: [],
  route: { geometry: { type: "MultiLineString", coordinates: [[[-52.7, 47.5], [-52.8, 47.6]]] }, distanceMeters: 1000, durationSeconds: 300, legs: [] },
  totalDistanceMeters: 1000, estimatedDrivingDurationSeconds: 300, estimatedStopDurationSeconds: 0,
  assumptions: [], unresolvedConstraints: [], explanation: "Verified route proposal",
}; }
async function authenticated(label: string) {
  const agent = request.agent(app); const email = `proposal-${label}@example.com`;
  await agent.post("/api/auth/register").set("Origin", "http://localhost:5173").send({ name: "Proposal User", email, password: "correct-horse-battery-staple" }).expect(201);
  const user = await getPrismaClient().user.findUniqueOrThrow({ where: { email } });
  const created = await agent.post("/api/conversations").set("Origin", "http://localhost:5173").expect(201);
  return { agent, conversationId: created.body.conversation.conversationId as string, userId: user.userId };
}
async function seed(conversationId: string, value: TripProposal) {
  const { userId } = await getPrismaClient().conversation.findUniqueOrThrow({ where: { conversationId: conversationId } });
  const { revision } = await conversationStore.load(userId, conversationId);
  await conversationStore.commit(userId, conversationId, revision, { ...createEmptyConversationState(), proposal: value, status: "proposed" }, { messages: [] });
}

describe("AI proposal confirmation", () => {
  it("persists only explicit confirmation and makes duplicates idempotent", async () => {
    const { agent, conversationId } = await authenticated("confirm"); await seed(conversationId, proposal());
    const path = `/api/conversations/${conversationId}/proposals/${proposal().proposalId}/confirm`;
    const first = await agent.post(path).set("Origin", "http://localhost:5173").send({ revision: 1 }).expect(201);
    const second = await agent.post(path).set("Origin", "http://localhost:5173").send({ revision: 1 }).expect(200);
    expect(second.body.trip.tripId).toBe(first.body.trip.tripId);
    expect(second.body.conversationRevision).toBe(first.body.conversationRevision);
    const detail = await agent.get(`/api/conversations/${conversationId}`).expect(200);
    expect(detail.body).toMatchObject({ status: "confirmed", proposal: null, confirmedTrip: { tripId: first.body.trip.tripId } });
    expect(await getPrismaClient().trip.count()).toBe(1);
  });

  it("rejects stale revisions and rejection never persists", async () => {
    const { agent, conversationId } = await authenticated("reject"); await seed(conversationId, proposal(2));
    const path = `/api/conversations/${conversationId}/proposals/${proposal().proposalId}`;
    await agent.post(`${path}/confirm`).set("Origin", "http://localhost:5173").send({ revision: 1 }).expect(409);
    await agent.post(`${path}/reject`).set("Origin", "http://localhost:5173").send({ revision: 2 }).expect(200);
    expect(await getPrismaClient().trip.count()).toBe(0);
  });

  it("blocks confirmation of an infeasible proposal and persists evaluated constraints for a feasible trip", async () => {
    const { agent, conversationId } = await authenticated("constraints");
    await seed(conversationId, { ...proposal(), feasibility: "infeasible", canConfirm: false, conflicts: [{ constraintId: "d", constraintType: "arrival_deadline", explanation: "Too late", alternatives: [] }] });
    await agent.post(`/api/conversations/${conversationId}/proposals/${proposal().proposalId}/confirm`).set("Origin", "http://localhost:5173").send({ revision: 1 }).expect(409);

    await seed(conversationId, {
      ...proposal(),
      feasibility: "feasible",
      canConfirm: true,
      estimatedTripDurationSeconds: 300,
      arrivalDeadlineAt: "2026-06-15T14:00:00.000Z",
      constraintEvaluations: [{
        constraintId: "arrival_deadline:trip:0",
        constraintType: "arrival_deadline",
        strength: "hard",
        requiredValue: "10:00 AM",
        actualValue: "8:05 AM",
        status: "satisfied",
        evidence: ["arrival"],
        explanation: "Estimated arrival meets the deadline.",
      }],
    });
    const saved = await agent.post(`/api/conversations/${conversationId}/proposals/${proposal().proposalId}/confirm`).set("Origin", "http://localhost:5173").send({ revision: 1 }).expect(201);
    expect(saved.body.trip.arrivalDeadline).toBe("2026-06-15T14:00:00.000Z");
    expect(saved.body.trip.constraints).toEqual(expect.objectContaining({ feasibility: "feasible" }));
  });

  it("isolates proposals between user sessions", async () => {
    const first = await authenticated("owner"); const second = await authenticated("other"); await seed(first.conversationId, proposal());
    await second.agent.post(`/api/conversations/${first.conversationId}/proposals/${proposal().proposalId}/confirm`).set("Origin", "http://localhost:5173").send({ revision: 1 }).expect(404);
  });
});
