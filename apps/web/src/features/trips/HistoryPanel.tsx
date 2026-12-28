import { useEffect, useState } from "react";
import type { SavedTrip, TripStatus } from "@gosmart/shared";
import { formatDistance, formatDuration } from "../routes/routeFormat";
import { deleteTrip, listTrips } from "../../api/trips";

const statusStyles: Record<TripStatus, string> = {
  PLANNED: "bg-blue-50 text-blue-700",
  IN_PROGRESS: "bg-amber-50 text-amber-800",
  COMPLETED: "bg-emerald-50 text-emerald-700",
  CANCELLED: "bg-slate-100 text-slate-600",
};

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
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 px-4">
        <h2 className="text-sm font-semibold text-slate-900">Trip history</h2>
        <button type="button" onClick={onClose} aria-label="Close history" className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50/60 p-4">
        {status === "loading" ? (
          <p role="status" className="flex items-center gap-2 text-sm text-slate-500">
            <span aria-hidden="true" className="spinner text-blue-600" />
            Loading trips…
          </p>
        ) : null}
        {status === "error" ? <p role="alert" className="alert-error">Trip history is temporarily unavailable.</p> : null}
        {deleteError ? <p role="alert" className="alert-error mb-3">{deleteError}</p> : null}
        {status === "ready" && !trips.length ? <p className="py-10 text-center text-sm text-slate-500">No saved trips yet.</p> : null}
        <div className="space-y-3">
          {trips.map((trip) => (
            <article key={trip.tripId} className="card p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0"><h3 className="text-sm leading-5 font-semibold break-words text-slate-900">{trip.stops[0]?.name} → {trip.stops.at(-1)?.name}</h3><p className="mt-1 text-xs text-slate-500">{new Date(trip.createdAt).toLocaleString()}</p></div>
                <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tracking-wide ${statusStyles[trip.status]}`}>{trip.status.replace("_", " ")}</span>
              </div>
              <p className="mt-2.5 text-[13px] font-medium text-slate-700 tabular-nums">{formatDistance(trip.totalDistanceMeters)} · {formatDuration(trip.estimatedDurationSeconds)}</p>
              {trip.arrivalDeadline ? <p className="mt-1 text-xs text-slate-500">Arrival deadline {formatHistoryDeadline(trip)}</p> : null}
              {trip.stops.length > 2 ? (
                <ol className="mt-2 list-inside list-decimal space-y-0.5 text-xs leading-5 text-slate-500">
                  {trip.stops.slice(1, -1).map((stop) => (
                    <li key={stop.stopId}>
                      {stop.name}
                      {stop.status === "VISITED" ? " · visited" : ""}
                    </li>
                  ))}
                </ol>
              ) : null}
              {confirmingId === trip.tripId ? (
                <div role="group" aria-label="Confirm trip deletion" className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3">
                  <p className="text-sm text-red-800">Delete this saved trip? This cannot be undone.</p>
                  <div className="mt-2.5 flex gap-2">
                    <button type="button" disabled={deletingId === trip.tripId} onClick={() => void remove(trip.tripId)} className="btn bg-red-600 py-1.5 text-white hover:bg-red-700 disabled:bg-slate-300">
                      {deletingId === trip.tripId ? "Deleting…" : "Confirm delete"}
                    </button>
                    <button type="button" disabled={deletingId === trip.tripId} onClick={() => setConfirmingId(null)} className="btn btn-secondary py-1.5">Cancel</button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex gap-2 border-t border-slate-100 pt-3">
                  <button type="button" onClick={() => onReopen(trip)} className="btn btn-secondary py-1.5">Reopen</button>
                  <button type="button" onClick={() => { setConfirmingId(trip.tripId); setDeleteError(null); }} className="btn py-1.5 text-red-600 hover:bg-red-50">Delete</button>
                </div>
              )}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
