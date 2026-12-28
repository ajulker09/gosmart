import type {
  ComputedRoute,
  ComputeRouteRequest,
  ComputeRouteResponse,
  RouteInstruction,
  RouteLeg,
} from "@gosmart/shared";
import { ApiError } from "./auth";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function nonnegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseInstruction(value: unknown): RouteInstruction {
  if (
    !isRecord(value) ||
    typeof value.text !== "string" ||
    !nonnegativeNumber(value.distanceMeters) ||
    !nonnegativeNumber(value.durationSeconds)
  ) {
    throw new Error("Invalid route response");
  }
  return {
    text: value.text,
    distanceMeters: value.distanceMeters,
    durationSeconds: value.durationSeconds,
  };
}

function parseLeg(value: unknown): RouteLeg {
  if (
    !isRecord(value) ||
    !nonnegativeNumber(value.distanceMeters) ||
    !nonnegativeNumber(value.durationSeconds) ||
    !Array.isArray(value.instructions)
  ) {
    throw new Error("Invalid route response");
  }
  return {
    distanceMeters: value.distanceMeters,
    durationSeconds: value.durationSeconds,
    instructions: value.instructions.map(parseInstruction),
  };
}

function parseGeometry(value: unknown): ComputedRoute["geometry"] {
  if (
    !isRecord(value) ||
    value.type !== "MultiLineString" ||
    !Array.isArray(value.coordinates)
  ) {
    throw new Error("Invalid route response");
  }
  const coordinates = value.coordinates.map((line) => {
    if (!Array.isArray(line) || line.length < 2) {
      throw new Error("Invalid route response");
    }
    return line.map((coordinate) => {
      if (
        !Array.isArray(coordinate) ||
        coordinate.length < 2 ||
        !coordinate.every(
          (number) => typeof number === "number" && Number.isFinite(number),
        )
      ) {
        throw new Error("Invalid route response");
      }
      return coordinate;
    });
  });
  return { type: "MultiLineString", coordinates };
}

function parseRoute(value: unknown): ComputedRoute {
  if (
    !isRecord(value) ||
    !nonnegativeNumber(value.distanceMeters) ||
    !nonnegativeNumber(value.durationSeconds) ||
    !Array.isArray(value.legs)
  ) {
    throw new Error("Invalid route response");
  }
  return {
    geometry: parseGeometry(value.geometry),
    distanceMeters: value.distanceMeters,
    durationSeconds: value.durationSeconds,
    legs: value.legs.map(parseLeg),
  };
}

async function safeError(response: Response) {
  let message = "Route calculation is temporarily unavailable.";
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === "string") message = body.error;
  } catch {
    // Keep the safe fallback.
  }
  return new ApiError(message, response.status);
}

export async function computeRoute(
  request: ComputeRouteRequest,
  signal?: AbortSignal,
) {
  const body: ComputeRouteRequest = {
    ...(request.forwardVia
      ? {
          forwardVia: {
            latitude: request.forwardVia.latitude,
            longitude: request.forwardVia.longitude,
          },
        }
      : {}),
    origin: {
      latitude: request.origin.latitude,
      longitude: request.origin.longitude,
    },
    destination: {
      latitude: request.destination.latitude,
      longitude: request.destination.longitude,
    },
    waypoints: request.waypoints.map((waypoint) => ({
      latitude: waypoint.latitude,
      longitude: waypoint.longitude,
    })),
  };
  const response = await fetch("/api/routes/compute", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await safeError(response);

  const responseBody = (await response.json()) as ComputeRouteResponse;
  if (!isRecord(responseBody) || !("route" in responseBody)) {
    throw new Error("Invalid route response");
  }
  return parseRoute(responseBody.route);
}
