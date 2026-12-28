import type { CreateTripRequest, SavedTrip, TripResponse, TripsResponse, TripStatus } from "@gosmart/shared";
import { ApiError } from "./auth";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseTrip(value: unknown): SavedTrip {
  if (!isRecord(value) || typeof value.tripId !== "string" || !["PLANNED", "IN_PROGRESS", "COMPLETED", "CANCELLED"].includes(String(value.status)) || typeof value.totalDistanceMeters !== "number" || typeof value.estimatedDurationSeconds !== "number" || typeof value.createdAt !== "string" || typeof value.updatedAt !== "string" || !Array.isArray(value.stops)) {
    throw new Error("Invalid trip response");
  }
  return value as unknown as SavedTrip;
}

async function safeError(response: Response) {
  let message = "Trip service is temporarily unavailable.";
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === "string") message = body.error;
  } catch {
    // Preserve the safe fallback.
  }
  return new ApiError(message, response.status);
}

export async function saveTrip(request: CreateTripRequest) {
  const response = await fetch("/api/trips", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request) });
  if (!response.ok) throw await safeError(response);
  return parseTrip(((await response.json()) as TripResponse).trip);
}

export async function listTrips() {
  const response = await fetch("/api/trips", { credentials: "same-origin" });
  if (!response.ok) throw await safeError(response);
  const body = (await response.json()) as TripsResponse;
  if (!isRecord(body) || !Array.isArray(body.trips)) throw new Error("Invalid trip response");
  return body.trips.map(parseTrip);
}

export async function updateTripStatus(tripId: string, status: TripStatus) {
  const response = await fetch(`/api/trips/${encodeURIComponent(tripId)}`, { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
  if (!response.ok) throw await safeError(response);
  return parseTrip(((await response.json()) as TripResponse).trip);
}

export async function markTripStopVisited(tripId: string, visitedStopPosition: number) {
  const response = await fetch(`/api/trips/${encodeURIComponent(tripId)}`, { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ visitedStopPosition }) });
  if (!response.ok) throw await safeError(response);
  return parseTrip(((await response.json()) as TripResponse).trip);
}

export async function deleteTrip(tripId: string) {
  const response = await fetch(`/api/trips/${encodeURIComponent(tripId)}`, { method: "DELETE", credentials: "same-origin" });
  if (!response.ok) throw await safeError(response);
}
