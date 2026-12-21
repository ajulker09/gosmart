import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getPrismaClient } from "../src/database.js";

const prisma = getPrismaClient();

async function createUser(label: string = randomUUID()) {
  return prisma.user.create({
    data: {
      name: `Test User ${label}`,
      email: `${label}@example.invalid`,
      passwordHash: "test-password-hash",
    },
  });
}

async function createTrip(
  userId: string,
  totalDistanceMeters = 1_000,
  estimatedDurationSeconds = 600,
) {
  return prisma.trip.create({
    data: {
      userId,
      totalDistanceMeters,
      estimatedDurationSeconds,
    },
  });
}

async function createStop(
  tripId: string,
  position = 0,
  latitude = 47.5615,
  longitude = -52.7126,
  estimatedDurationSeconds = 60,
) {
  return prisma.stop.create({
    data: {
      tripId,
      position,
      type: position === 0 ? "ORIGIN" : "DESTINATION",
      name: `Stop ${position}`,
      latitude,
      longitude,
      estimatedDurationSeconds,
    },
  });
}

describe("database model integration", () => {
  it("creates, reads, updates, and deletes records across all eight models", async () => {
    const user = await createUser();
    const session = await prisma.session.create({
      data: {
        userId: user.userId,
        tokenHash: `token-${randomUUID()}`,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const planningSession = await prisma.planningSession.create({
      data: { userId: user.userId, context: { stage: "origin" } },
    });
    const trip = await createTrip(user.userId);
    const stop = await createStop(trip.tripId);
    const routingPreference = await prisma.routingPreference.create({
      data: { userId: user.userId },
    });
    const personalPreference = await prisma.personalPreference.create({
      data: {
        userId: user.userId,
        category: "food",
        preference: "vegetarian",
      },
    });
    const evaluationEvent = await prisma.evaluationEvent.create({
      data: {
        requestId: randomUUID(),
        eventType: "MODEL_CALL",
        operationName: "database_test",
        status: "SUCCESS",
        latencyMs: 25,
        inputTokens: 10,
        outputTokens: 5,
        estimatedCost: "0.001000",
      },
    });

    expect(await prisma.user.findUnique({ where: { userId: user.userId } })).toBeTruthy();
    expect(await prisma.session.findUnique({ where: { sessionId: session.sessionId } })).toBeTruthy();
    expect(
      await prisma.planningSession.findUnique({
        where: { planningSessionId: planningSession.planningSessionId },
      }),
    ).toBeTruthy();
    expect(await prisma.trip.findUnique({ where: { tripId: trip.tripId } })).toBeTruthy();
    expect(await prisma.stop.findUnique({ where: { stopId: stop.stopId } })).toBeTruthy();
    expect(
      await prisma.routingPreference.findUnique({
        where: { preferenceId: routingPreference.preferenceId },
      }),
    ).toBeTruthy();
    expect(
      await prisma.personalPreference.findUnique({
        where: { preferenceId: personalPreference.preferenceId },
      }),
    ).toBeTruthy();
    expect(
      await prisma.evaluationEvent.findUnique({
        where: { eventId: evaluationEvent.eventId },
      }),
    ).toBeTruthy();

    await prisma.user.update({
      where: { userId: user.userId },
      data: { name: "Updated Test User" },
    });
    await prisma.session.update({
      where: { sessionId: session.sessionId },
      data: { expiresAt: new Date(Date.now() + 120_000) },
    });
    await prisma.planningSession.update({
      where: { planningSessionId: planningSession.planningSessionId },
      data: { context: { stage: "destination" } },
    });
    await prisma.trip.update({
      where: { tripId: trip.tripId },
      data: { status: "IN_PROGRESS" },
    });
    await prisma.stop.update({
      where: { stopId: stop.stopId },
      data: { status: "VISITED" },
    });
    await prisma.routingPreference.update({
      where: { preferenceId: routingPreference.preferenceId },
      data: { avoidHighways: true },
    });
    await prisma.personalPreference.update({
      where: { preferenceId: personalPreference.preferenceId },
      data: { preference: "plant-based" },
    });
    await prisma.evaluationEvent.update({
      where: { eventId: evaluationEvent.eventId },
      data: { status: "FAILURE", errorCode: "TEST_ERROR" },
    });

    expect(
      (await prisma.user.findUniqueOrThrow({ where: { userId: user.userId } })).name,
    ).toBe("Updated Test User");
    expect(
      (
        await prisma.planningSession.findUniqueOrThrow({
          where: { planningSessionId: planningSession.planningSessionId },
        })
      ).context,
    ).toEqual({ stage: "destination" });
    expect(
      (await prisma.trip.findUniqueOrThrow({ where: { tripId: trip.tripId } })).status,
    ).toBe("IN_PROGRESS");
    expect(
      (await prisma.stop.findUniqueOrThrow({ where: { stopId: stop.stopId } })).status,
    ).toBe("VISITED");
    expect(
      (
        await prisma.routingPreference.findUniqueOrThrow({
          where: { preferenceId: routingPreference.preferenceId },
        })
      ).avoidHighways,
    ).toBe(true);
    expect(
      (
        await prisma.personalPreference.findUniqueOrThrow({
          where: { preferenceId: personalPreference.preferenceId },
        })
      ).preference,
    ).toBe("plant-based");
    expect(
      (
        await prisma.evaluationEvent.findUniqueOrThrow({
          where: { eventId: evaluationEvent.eventId },
        })
      ).errorCode,
    ).toBe("TEST_ERROR");

    await prisma.stop.delete({ where: { stopId: stop.stopId } });
    await prisma.trip.delete({ where: { tripId: trip.tripId } });
    await prisma.session.delete({ where: { sessionId: session.sessionId } });
    await prisma.planningSession.delete({
      where: { planningSessionId: planningSession.planningSessionId },
    });
    await prisma.routingPreference.delete({
      where: { preferenceId: routingPreference.preferenceId },
    });
    await prisma.personalPreference.delete({
      where: { preferenceId: personalPreference.preferenceId },
    });
    await prisma.user.delete({ where: { userId: user.userId } });
    await prisma.evaluationEvent.delete({
      where: { eventId: evaluationEvent.eventId },
    });

    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.planningSession.count()).toBe(0);
    expect(await prisma.trip.count()).toBe(0);
    expect(await prisma.stop.count()).toBe(0);
    expect(await prisma.routingPreference.count()).toBe(0);
    expect(await prisma.personalPreference.count()).toBe(0);
    expect(await prisma.evaluationEvent.count()).toBe(0);
  });

  it("enforces foreign keys", async () => {
    await expect(
      prisma.trip.create({
        data: {
          userId: randomUUID(),
          totalDistanceMeters: 100,
          estimatedDurationSeconds: 60,
        },
      }),
    ).rejects.toThrow();
  });

  it("enforces unique user email and session token values", async () => {
    const firstUser = await createUser("unique-email");
    const secondUser = await createUser("unique-token");
    const tokenHash = `token-${randomUUID()}`;
    await prisma.session.create({
      data: {
        userId: firstUser.userId,
        tokenHash,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    await expect(createUser("unique-email")).rejects.toThrow();
    await expect(
      prisma.session.create({
        data: {
          userId: secondUser.userId,
          tokenHash,
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    ).rejects.toThrow();
  });

  it("allows only one authentication session per user", async () => {
    const user = await createUser();
    await prisma.session.create({
      data: {
        userId: user.userId,
        tokenHash: `token-${randomUUID()}`,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    await expect(
      prisma.session.create({
        data: {
          userId: user.userId,
          tokenHash: `token-${randomUUID()}`,
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    ).rejects.toThrow();
  });

  it("allows only one planning session per user", async () => {
    const user = await createUser();
    await prisma.planningSession.create({
      data: { userId: user.userId, context: { stage: "origin" } },
    });

    await expect(
      prisma.planningSession.create({
        data: { userId: user.userId, context: { stage: "destination" } },
      }),
    ).rejects.toThrow();
  });

  it("allows only one routing preference per user", async () => {
    const user = await createUser();
    await prisma.routingPreference.create({ data: { userId: user.userId } });

    await expect(
      prisma.routingPreference.create({ data: { userId: user.userId } }),
    ).rejects.toThrow();
  });

  it("enforces unique stop positions within a trip", async () => {
    const user = await createUser();
    const trip = await createTrip(user.userId);
    await createStop(trip.tripId, 0);

    await expect(createStop(trip.tripId, 0)).rejects.toThrow();
  });

  it.each([
    { label: "latitude above 90", latitude: 90.1, longitude: 0 },
    { label: "latitude below -90", latitude: -90.1, longitude: 0 },
    { label: "longitude above 180", latitude: 0, longitude: 180.1 },
    { label: "longitude below -180", latitude: 0, longitude: -180.1 },
  ])("rejects invalid coordinates: $label", async ({ latitude, longitude }) => {
    const user = await createUser();
    const trip = await createTrip(user.userId);

    await expect(createStop(trip.tripId, 0, latitude, longitude)).rejects.toThrow();
  });

  it.each([
    { label: "negative trip distance", distance: -1, duration: 60 },
    { label: "negative trip duration", distance: 100, duration: -1 },
  ])("rejects $label", async ({ distance, duration }) => {
    const user = await createUser();
    await expect(createTrip(user.userId, distance, duration)).rejects.toThrow();
  });

  it("rejects negative stop durations", async () => {
    const user = await createUser();
    const trip = await createTrip(user.userId);

    await expect(createStop(trip.tripId, 0, 0, 0, -1)).rejects.toThrow();
  });

  it("cascades user deletion to all user-owned records", async () => {
    const user = await createUser();
    await prisma.session.create({
      data: {
        userId: user.userId,
        tokenHash: `token-${randomUUID()}`,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    await prisma.planningSession.create({
      data: { userId: user.userId, context: { stage: "origin" } },
    });
    await prisma.routingPreference.create({ data: { userId: user.userId } });
    await prisma.personalPreference.create({
      data: {
        userId: user.userId,
        category: "food",
        preference: "vegetarian",
      },
    });
    const trip = await createTrip(user.userId);
    await createStop(trip.tripId);

    await prisma.user.delete({ where: { userId: user.userId } });

    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.planningSession.count()).toBe(0);
    expect(await prisma.routingPreference.count()).toBe(0);
    expect(await prisma.personalPreference.count()).toBe(0);
    expect(await prisma.trip.count()).toBe(0);
    expect(await prisma.stop.count()).toBe(0);
  });

  it("cascades trip deletion to its stops without deleting the user", async () => {
    const user = await createUser();
    const trip = await createTrip(user.userId);
    await createStop(trip.tripId);

    await prisma.trip.delete({ where: { tripId: trip.tripId } });

    expect(await prisma.stop.count()).toBe(0);
    expect(await prisma.user.count({ where: { userId: user.userId } })).toBe(1);
  });

  it("keeps evaluation events independent of user deletion", async () => {
    const user = await createUser();
    const event = await prisma.evaluationEvent.create({
      data: {
        requestId: randomUUID(),
        eventType: "REQUEST_OUTCOME",
        operationName: "independence_test",
        status: "SUCCESS",
        latencyMs: 10,
      },
    });

    await prisma.user.delete({ where: { userId: user.userId } });

    expect(
      await prisma.evaluationEvent.count({ where: { eventId: event.eventId } }),
    ).toBe(1);
  });
});
