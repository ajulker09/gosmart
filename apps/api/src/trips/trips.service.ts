import type { CreateTripRequest, SavedTrip, TripStatus } from "@gosmart/shared";
import type { PrismaClient } from "../generated/prisma/client.js";
import { getPrismaClient } from "../database.js";

export class TripNotFoundError extends Error {}
export class InvalidTripTransitionError extends Error {}

const transitions: Record<TripStatus, TripStatus[]> = {
  PLANNED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "CANCELLED"],
  // Restarting navigation begins a new attempt on the same saved trip.
  COMPLETED: ["IN_PROGRESS"],
  CANCELLED: ["IN_PROGRESS"],
};

type TripWithStops = Awaited<ReturnType<PrismaClient["trip"]["findFirstOrThrow"]>> & {
  stops: Array<{
    stopId: string;
    position: number;
    type: "ORIGIN" | "WAYPOINT" | "DESTINATION";
    name: string;
    address: string | null;
    latitude: number;
    longitude: number;
    providerPlaceId: string | null;
    estimatedDurationSeconds: number;
    status: "PENDING" | "VISITED" | "SKIPPED";
  }>;
  arrivalDeadline: Date | null;
  constraints: unknown;
};

function serialize(trip: TripWithStops): SavedTrip {
  return {
    tripId: trip.tripId,
    status: trip.status,
    totalDistanceMeters: trip.totalDistanceMeters,
    estimatedDurationSeconds: trip.estimatedDurationSeconds,
    createdAt: trip.createdAt.toISOString(),
    updatedAt: trip.updatedAt.toISOString(),
    completedAt: trip.completedAt?.toISOString() ?? null,
    arrivalDeadline: trip.arrivalDeadline?.toISOString() ?? null,
    constraints: trip.constraints ?? null,
    stops: trip.stops.map((stop) => ({
      stopId: stop.stopId,
      position: stop.position,
      type: stop.type,
      name: stop.name,
      ...(stop.address ? { address: stop.address } : {}),
      latitude: stop.latitude,
      longitude: stop.longitude,
      ...(stop.providerPlaceId ? { providerPlaceId: stop.providerPlaceId } : {}),
      estimatedDurationSeconds: stop.estimatedDurationSeconds,
      status: stop.status,
    })),
  };
}

const includeStops = { stops: { orderBy: { position: "asc" as const } } };

export class TripsService {
  constructor(private readonly prisma = getPrismaClient()) {}

  async create(userId: string, request: CreateTripRequest) {
    let result;
    try {
      result = await this.prisma.$transaction(async (transaction) => {
      const existing = await transaction.trip.findUnique({
        where: {
          userId_confirmationKey: { userId, confirmationKey: request.confirmationKey },
        },
        include: includeStops,
      });
      if (existing) return { trip: existing, created: false };
      const trip = await transaction.trip.create({
        data: {
          userId,
          confirmationKey: request.confirmationKey,
          totalDistanceMeters: request.totalDistanceMeters,
          estimatedDurationSeconds: request.estimatedDurationSeconds,
          arrivalDeadline: request.arrivalDeadline ? new Date(request.arrivalDeadline) : null,
          ...(request.constraints === undefined ? {} : { constraints: request.constraints as object }),
          stops: {
            create: request.stops.map((stop, position) => ({
              position,
              type: stop.type,
              name: stop.name,
              address: stop.address ?? null,
              latitude: stop.latitude,
              longitude: stop.longitude,
              providerPlaceId: stop.providerPlaceId ?? null,
              estimatedDurationSeconds: stop.estimatedDurationSeconds,
            })),
          },
        },
        include: includeStops,
      });
      return { trip, created: true };
      });
    } catch (error) {
      const existing = await this.prisma.trip.findUnique({
        where: {
          userId_confirmationKey: { userId, confirmationKey: request.confirmationKey },
        },
        include: includeStops,
      });
      if (!existing) throw error;
      result = { trip: existing, created: false };
    }
    return { trip: serialize(result.trip as TripWithStops), created: result.created };
  }

  async list(userId: string) {
    const trips = await this.prisma.trip.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      include: includeStops,
    });
    return trips.map((trip) => serialize(trip as TripWithStops));
  }

  async get(userId: string, tripId: string) {
    const trip = await this.prisma.trip.findFirst({
      where: { tripId, userId },
      include: includeStops,
    });
    if (!trip) throw new TripNotFoundError();
    return serialize(trip as TripWithStops);
  }

  async updateStatus(userId: string, tripId: string, status: TripStatus) {
    return this.prisma.$transaction(async (transaction) => {
      const current = await transaction.trip.findFirst({ where: { tripId, userId } });
      if (!current) throw new TripNotFoundError();
      if (current.status !== status && !transitions[current.status].includes(status)) {
        throw new InvalidTripTransitionError();
      }
      const restarting =
        status === "IN_PROGRESS" &&
        (current.status === "COMPLETED" || current.status === "CANCELLED");
      const trip = await transaction.trip.update({
        where: { tripId },
        data: {
          status,
          completedAt:
            status === "COMPLETED"
              ? current.status === "COMPLETED" && current.completedAt
                ? current.completedAt
                : new Date()
              : null,
          ...(status === "IN_PROGRESS"
            ? {
                stops: restarting
                  ? {
                      updateMany: [
                        { where: { type: "ORIGIN" }, data: { status: "VISITED" } },
                        { where: { type: { not: "ORIGIN" } }, data: { status: "PENDING" } },
                      ],
                    }
                  : { updateMany: { where: { type: "ORIGIN" }, data: { status: "VISITED" } } },
              }
            : status === "COMPLETED"
              ? { stops: { updateMany: { where: {}, data: { status: "VISITED" } } } }
              : {}),
        },
        include: includeStops,
      });
      return serialize(trip as TripWithStops);
    });
  }

  async markStopVisited(userId: string, tripId: string, position: number) {
    return this.prisma.$transaction(async (transaction) => {
      const current = await transaction.trip.findFirst({
        where: { tripId, userId },
        include: includeStops,
      });
      if (!current) throw new TripNotFoundError();
      if (current.status !== "IN_PROGRESS") throw new InvalidTripTransitionError();

      const stop = current.stops.find((candidate) => candidate.position === position);
      if (!stop || stop.type !== "WAYPOINT") throw new InvalidTripTransitionError();

      await transaction.stop.updateMany({
        where: { tripId, position: { lte: position }, type: { not: "DESTINATION" } },
        data: { status: "VISITED" },
      });
      const trip = await transaction.trip.findFirstOrThrow({
        where: { tripId, userId },
        include: includeStops,
      });
      return serialize(trip as TripWithStops);
    });
  }

  async delete(userId: string, tripId: string) {
    const result = await this.prisma.trip.deleteMany({ where: { tripId, userId } });
    if (!result.count) throw new TripNotFoundError();
  }
}

export const tripsService = new TripsService();
