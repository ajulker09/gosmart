import type {
  LocationResponse,
  LocationResult,
  LocationResultsResponse,
} from "@gosmart/shared";
import { ApiError } from "./auth";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseLocation(value: unknown): LocationResult {
  if (!isRecord(value)) throw new Error("Invalid location response");
  const { id, label, latitude, longitude, resultType } = value;
  if (
    typeof id !== "string" ||
    typeof label !== "string" ||
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    typeof resultType !== "string"
  ) {
    throw new Error("Invalid location response");
  }

  const location: LocationResult = {
    id,
    label,
    latitude,
    longitude,
    resultType,
  };
  for (const key of [
    "name",
    "addressLine1",
    "addressLine2",
    "city",
    "state",
    "country",
    "postcode",
  ] as const) {
    if (typeof value[key] === "string") location[key] = value[key];
  }
  return location;
}

async function safeError(response: Response) {
  let message = "Place search is temporarily unavailable.";
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === "string") message = body.error;
  } catch {
    // Keep the safe fallback.
  }
  return new ApiError(message, response.status);
}

async function getJson(path: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await safeError(response);
  return response.json() as Promise<unknown>;
}

export async function autocompletePlaces(query: string, signal?: AbortSignal) {
  const parameters = new URLSearchParams({ q: query, limit: "5" });
  const body = (await getJson(
    `/api/places/autocomplete?${parameters}`,
    signal,
  )) as LocationResultsResponse;
  if (!isRecord(body) || !Array.isArray(body.locations)) {
    throw new Error("Invalid location response");
  }
  return body.locations.map(parseLocation);
}

export async function reverseGeocode(
  latitude: number,
  longitude: number,
  signal?: AbortSignal,
) {
  const parameters = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
  });
  const body = (await getJson(
    `/api/places/reverse?${parameters}`,
    signal,
  )) as LocationResponse;
  if (!isRecord(body) || !("location" in body)) {
    throw new Error("Invalid location response");
  }
  return body.location === null ? null : parseLocation(body.location);
}
