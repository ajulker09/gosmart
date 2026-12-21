import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { getPrismaClient } from "../src/database.js";
import { tripsService } from "../src/trips/trips.service.js";
import { vi } from "vitest";

const appOrigin = "http://localhost:5173";
const prisma = getPrismaClient();

async function authenticatedAgent(label: string) {
  const agent = request.agent(app);
  await agent
    .post("/api/auth/register")
    .set("Origin", appOrigin)
    .send({
      name: `Trip ${label}`,
      email: `trip-${label}-${randomUUID()}@example.com`,
      password: "correct-horse-battery-staple",
    })
    .expect(201);
  return agent;
}

function tripRequest(confirmationKey = randomUUID()) {
  return {
    confirmationKey,
    totalDistanceMeters: 4_200,
    estimatedDurationSeconds: 720,
    stops: [
      {
        type: "ORIGIN",
        name: "Memorial University",
        address: "St. John's, NL",
        latitude: 47.5724,
        longitude: -52.7322,
        providerPlaceId: "origin-place",
        estimatedDurationSeconds: 0,
      },
      {
        type: "WAYPOINT",
        name: "Farmers' Market",
        latitude: 47.555,
        longitude: -52.75,
        estimatedDurationSeconds: 300,
      },
      {
        type: "DESTINATION",
        name: "Avalon Mall",
        latitude: 47.5618,
        longitude: -52.7544,
        estimatedDurationSeconds: 0,
      },
    ],
  };
}

describe("trip API integration", () => {
  it("atomically saves ordered stops and makes repeated confirmation idempotent", async () => {
    const agent = await authenticatedAgent("save");
    const body = tripRequest();
    const first = await agent.post("/api/trips").set("Origin", appOrigin).send(body).expect(201);
    const duplicate = await agent.post("/api/trips").set("Origin", appOrigin).send(body).expect(200);

    expect(duplicate.body.trip.tripId).toBe(first.body.trip.tripId);
    expect(first.body.trip.stops.map((stop: { type: string }) => stop.type)).toEqual([
      "ORIGIN",
      "WAYPOINT",
      "DESTINATION",
    ]);
    expect(await prisma.trip.count()).toBe(1);
    expect(await prisma.stop.count()).toBe(3);
  });

  it("rejects invalid unconfirmed trip data without partial records", async () => {
    const agent = await authenticatedAgent("invalid");
    const body = tripRequest();
    body.stops = body.stops.slice(1);
    await agent.post("/api/trips").set("Origin", appOrigin).send(body).expect(400);
    expect(await prisma.trip.count()).toBe(0);
    expect(await prisma.stop.count()).toBe(0);
  });

  it("enforces planned, in-progress, and completed transitions", async () => {
    const agent = await authenticatedAgent("status");
    const created = await agent.post("/api/trips").set("Origin", appOrigin).send(tripRequest()).expect(201);
    const tripId = created.body.trip.tripId as string;

    const started = await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ status: "IN_PROGRESS" }).expect(200);
    expect(started.body.trip.status).toBe("IN_PROGRESS");
    expect(started.body.trip.stops[0].status).toBe("VISITED");

    const completed = await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ status: "COMPLETED" }).expect(200);
    expect(completed.body.trip.status).toBe("COMPLETED");
    expect(completed.body.trip.completedAt).toEqual(expect.any(String));
    expect(completed.body.trip.stops.every((stop: { status: string }) => stop.status === "VISITED")).toBe(true);

    await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ status: "CANCELLED" }).expect(409);
    await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ status: "PLANNED" }).expect(409);

    const restarted = await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ status: "IN_PROGRESS" }).expect(200);
    expect(restarted.body.trip.status).toBe("IN_PROGRESS");
    expect(restarted.body.trip.completedAt).toBeNull();
    expect(restarted.body.trip.stops.find((stop: { type: string }) => stop.type === "WAYPOINT").status).toBe("PENDING");
  });

  it("supports cancellation from planned and rejects further transitions", async () => {
    const agent = await authenticatedAgent("cancel");
    const created = await agent.post("/api/trips").set("Origin", appOrigin).send(tripRequest()).expect(201);
    const tripId = created.body.trip.tripId as string;
    const cancelled = await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ status: "CANCELLED" }).expect(200);
    expect(cancelled.body.trip.status).toBe("CANCELLED");
    await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ status: "COMPLETED" }).expect(409);

    const restarted = await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ status: "IN_PROGRESS" }).expect(200);
    expect(restarted.body.trip.status).toBe("IN_PROGRESS");
  });

  it("makes concurrent requests with the same confirmation key create one trip", async () => {
    const agent = await authenticatedAgent("concurrent");
    const body = tripRequest();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => agent.post("/api/trips").set("Origin", appOrigin).send(body)),
    );

    expect(responses.every((response) => response.status === 200 || response.status === 201)).toBe(true);
    expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
    expect(new Set(responses.map((response) => response.body.trip.tripId)).size).toBe(1);
    expect(await prisma.trip.count()).toBe(1);
    expect(await prisma.stop.count()).toBe(3);
  });

  it("persists an intermediate stop as visited while navigation is in progress", async () => {
    const agent = await authenticatedAgent("stop-progress");
    const other = await authenticatedAgent("stop-progress-other");
    const created = await agent.post("/api/trips").set("Origin", appOrigin).send(tripRequest()).expect(201);
    const tripId = created.body.trip.tripId as string;

    await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ visitedStopPosition: 1 }).expect(409);
    await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ status: "IN_PROGRESS" }).expect(200);
    await other.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ visitedStopPosition: 1 }).expect(404);
    await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ visitedStopPosition: 2 }).expect(409);

    const visited = await agent.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ visitedStopPosition: 1 }).expect(200);
    expect(visited.body.trip.status).toBe("IN_PROGRESS");
    expect(visited.body.trip.stops.map((stop: { status: string }) => stop.status)).toEqual([
      "VISITED",
      "VISITED",
      "PENDING",
    ]);
  });

  it("requires authentication and returns safe errors for trip requests", async () => {
    await request(app).get("/api/trips").expect(401, { error: "Authentication required" });

    const agent = await authenticatedAgent("safe-errors");
    const listFailure = vi.spyOn(tripsService, "list").mockRejectedValue(new Error("database detail: Trip.confirmationKey"));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await agent.get("/api/trips").expect(503);
      expect(response.headers["content-type"]).toMatch(/application\/json/);
      expect(response.body).toEqual({ error: "Trip history is temporarily unavailable" });
      expect(response.text).not.toContain("confirmationKey");
      expect(response.text).not.toContain("Prisma");
    } finally {
      listFailure.mockRestore();
      errorLog.mockRestore();
    }

    const malformed = await agent
      .post("/api/trips")
      .set("Origin", appOrigin)
      .set("Content-Type", "application/json")
      .send("{bad")
      .expect(400);
    expect(malformed.headers["content-type"]).toMatch(/application\/json/);
    expect(malformed.body).toEqual({ error: "Invalid JSON request" });
    expect(malformed.text).not.toContain("SyntaxError");
    expect(malformed.text).not.toContain("node_modules");

    const missing = await request(app).get("/api/does-not-exist").expect(404);
    expect(missing.headers["content-type"]).toMatch(/application\/json/);
    expect(missing.body).toEqual({ error: "Not found" });

    await agent.patch("/api/trips/not-a-uuid").set("Origin", appOrigin).send({}).expect(400, { error: "Invalid trip update" });
  });

  it("enforces ownership for retrieval, updates, and deletion", async () => {
    const owner = await authenticatedAgent("owner");
    const other = await authenticatedAgent("other");
    const created = await owner.post("/api/trips").set("Origin", appOrigin).send(tripRequest()).expect(201);
    const tripId = created.body.trip.tripId as string;

    await other.get(`/api/trips/${tripId}`).expect(404);
    await other.patch(`/api/trips/${tripId}`).set("Origin", appOrigin).send({ status: "IN_PROGRESS" }).expect(404);
    await other.delete(`/api/trips/${tripId}`).set("Origin", appOrigin).expect(404);
    await owner.get(`/api/trips/${tripId}`).expect(200);
  });

  it("lists owned trips and deletes a trip with its stops", async () => {
    const agent = await authenticatedAgent("delete");
    const created = await agent.post("/api/trips").set("Origin", appOrigin).send(tripRequest()).expect(201);
    const tripId = created.body.trip.tripId as string;
    const list = await agent.get("/api/trips").expect(200);
    expect(list.body.trips).toHaveLength(1);
    await agent.delete(`/api/trips/${tripId}`).set("Origin", appOrigin).expect(204);
    expect(await prisma.trip.count()).toBe(0);
    expect(await prisma.stop.count()).toBe(0);
  });
});
