import { useEffect, useState } from "react";
import type { SavedTrip } from "@gosmart/shared";
import { deleteTrip, listTrips } from "../../api/trips";

function formatHistoryDeadline(trip: SavedTrip): string {
  const timeZone = trip.constraints && typeof trip.constraints === "object" && trip.constraints !== null && "timezone" in trip.constraints
    && typeof (trip.constraints as { timezone?: unknown }).timezone === "string"
    ? (trip.constraints as { timezone: string }).timezone
    : undefined;
  const date = new Date(trip.arrivalDeadline ?? "");
  try {
    return new Intl.DateTimeFormat([], {
      ...(timeZone ? { timeZone } : {}),
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function HistoryPanel({ onClose, onDelete, onReopen }: { onClose: () => void; onDelete: (tripId: string) => void; onReopen: (trip: SavedTrip) => void }) {
  const [trips, setTrips] = useState<SavedTrip[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void listTrips().then((result) => {
      if (active) { setTrips(result); setStatus("ready"); }
    }).catch(() => active && setStatus("error"));
    return () => void (active = false);
  }, []);

  async function remove(tripId: string) {
    setDeletingId(tripId);
    setDeleteError(null);
    try {
      await deleteTrip(tripId);
      setTrips((current) => current.filter((trip) => trip.tripId !== tripId));
      setConfirmingId(null);
      onDelete(tripId);
    } catch {
      setDeleteError("The trip could not be deleted. Please try again.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section aria-label="Trip history" className="flex h-full min-h-0 flex-col bg-white">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 px-4">
        <h2 className="font-semibold text-slate-900">Trip history</h2>
        <button type="button" onClick={onClose} aria-label="Close history" className="rounded-full p-2 text-slate-500 hover:bg-slate-100">×</button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {status === "loading" ? <p role="status" className="text-sm text-slate-500">Loading trips…</p> : null}
        {status === "error" ? <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">Trip history is temporarily unavailable.</p> : null}
        {deleteError ? <p role="alert" className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700">{deleteError}</p> : null}
        {status === "ready" && !trips.length ? <p className="py-10 text-center text-sm text-slate-500">No saved trips yet.</p> : null}
        <div className="space-y-3">
          {trips.map((trip) => (
            <article key={trip.tripId} className="rounded-xl border border-slate-200 p-4 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div><h3 className="font-semibold text-slate-900">{trip.stops[0]?.name} → {trip.stops.at(-1)?.name}</h3><p className="mt-1 text-xs text-slate-500">{new Date(trip.createdAt).toLocaleString()}</p></div>
                <span className="rounded-full bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-600">{trip.status.replace("_", " ")}</span>
              </div>
              <p className="mt-2 text-sm text-slate-600">{(trip.totalDistanceMeters / 1_000).toFixed(1)} km · {Math.max(1, Math.round(trip.estimatedDurationSeconds / 60))} min</p>
              {trip.arrivalDeadline ? <p className="mt-1 text-xs text-slate-500">Arrival deadline {formatHistoryDeadline(trip)}</p> : null}
              {trip.stops.length > 2 ? (
                <ol className="mt-2 list-inside list-decimal text-xs text-slate-500">
                  {trip.stops.slice(1, -1).map((stop) => (
                    <li key={stop.stopId}>
                      {stop.name}
                      {stop.status === "VISITED" ? " · visited" : ""}
                    </li>
                  ))}
                </ol>
              ) : null}
              {confirmingId === trip.tripId ? (
                <div role="group" aria-label="Confirm trip deletion" className="mt-3 rounded-md bg-red-50 p-3">
                  <p className="text-sm text-red-800">Delete this saved trip? This cannot be undone.</p>
                  <div className="mt-2 flex gap-2">
                    <button type="button" disabled={deletingId === trip.tripId} onClick={() => void remove(trip.tripId)} className="rounded-md bg-red-600 px-3 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:bg-slate-300">
                      {deletingId === trip.tripId ? "Deleting…" : "Confirm delete"}
                    </button>
                    <button type="button" disabled={deletingId === trip.tripId} onClick={() => setConfirmingId(null)} className="rounded-md px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-white">Cancel</button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={() => onReopen(trip)} className="rounded-md bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700">Reopen</button>
                  <button type="button" onClick={() => { setConfirmingId(trip.tripId); setDeleteError(null); }} className="rounded-md px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50">Delete</button>
                </div>
              )}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
