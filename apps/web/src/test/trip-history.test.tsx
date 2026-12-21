import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SavedTrip } from "@gosmart/shared";
import { describe, expect, it, vi } from "vitest";
import { HistoryPanel } from "../features/trips/HistoryPanel";
import { saveTrip, updateTripStatus } from "../api/trips";

const trip: SavedTrip = {
  tripId: "11111111-1111-4111-8111-111111111111",
  status: "COMPLETED",
  totalDistanceMeters: 4200,
  estimatedDurationSeconds: 720,
  createdAt: "2026-12-21T12:00:00.000Z",
  updatedAt: "2026-12-21T12:12:00.000Z",
  completedAt: "2026-12-21T12:12:00.000Z",
  stops: [
    { stopId: "origin", position: 0, type: "ORIGIN", name: "Memorial University", latitude: 47.5724, longitude: -52.7322, estimatedDurationSeconds: 0, status: "VISITED" },
    { stopId: "waypoint", position: 1, type: "WAYPOINT", name: "Farmers' Market", latitude: 47.555, longitude: -52.75, estimatedDurationSeconds: 0, status: "VISITED" },
    { stopId: "destination", position: 2, type: "DESTINATION", name: "Avalon Mall", latitude: 47.5618, longitude: -52.7544, estimatedDurationSeconds: 0, status: "VISITED" },
  ],
};

describe("trip persistence frontend", () => {
  it("serializes explicit saves and status updates through relative authenticated APIs", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ trip }), { status: 201, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ trip: { ...trip, status: "IN_PROGRESS" } }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await saveTrip({ confirmationKey: "22222222-2222-4222-8222-222222222222", totalDistanceMeters: 4200, estimatedDurationSeconds: 720, stops: trip.stops.map(({ type, name, latitude, longitude, estimatedDurationSeconds }) => ({ type, name, latitude, longitude, estimatedDurationSeconds })) });
    await updateTripStatus(trip.tripId, "IN_PROGRESS");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/trips");
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`/api/trips/${trip.tripId}`);
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(expect.objectContaining({ method: "PATCH", body: JSON.stringify({ status: "IN_PROGRESS" }) }));
  });

  it("loads trip details and provides reopen and deletion actions", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ trips: [trip] }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const onReopen = vi.fn();
    const onDelete = vi.fn();
    render(<HistoryPanel onClose={vi.fn()} onDelete={onDelete} onReopen={onReopen} />);
    expect(await screen.findByText(/Memorial University → Avalon Mall/)).toBeVisible();
    expect(screen.getByText("Farmers' Market · visited")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(onReopen).toHaveBeenCalledWith(trip);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText("Delete this saved trip? This cannot be undone.")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Confirm delete" })).not.toBeInTheDocument();
    expect(screen.getByText(/Memorial University → Avalon Mall/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith(trip.tripId));
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(expect.objectContaining({ method: "DELETE" }));
    expect(screen.queryByText(/Memorial University → Avalon Mall/)).not.toBeInTheDocument();
  });
});
