import type { SavedTrip } from "@gosmart/shared";

export function TripActions({ trip, isSaving, error, onSave }: { trip: SavedTrip | null; isSaving: boolean; error: string | null; onSave: () => void }) {
  return (
    <section aria-label="Trip persistence" className="border-b border-slate-200 px-4 py-3">
      {trip ? (
        <div className="flex items-center justify-between gap-3 rounded-lg bg-emerald-50 px-3 py-2">
          <div><p className="text-sm font-semibold text-emerald-800">Trip saved</p><p className="text-xs capitalize text-emerald-700">{trip.status.toLowerCase().replace("_", " ")}</p></div>
          <span aria-hidden="true" className="text-xl text-emerald-700">✓</span>
        </div>
      ) : (
        <button type="button" onClick={onSave} disabled={isSaving} className="w-full rounded-md border border-blue-600 px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:border-slate-300 disabled:text-slate-400">
          {isSaving ? "Saving trip…" : "Save this trip"}
        </button>
      )}
      {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
    </section>
  );
}
