import type { SavedTrip } from "@gosmart/shared";

export function TripActions({ trip, isSaving, error, onSave }: { trip: SavedTrip | null; isSaving: boolean; error: string | null; onSave: () => void }) {
  return (
    <section aria-label="Trip persistence" className="px-4 pt-4 pb-2.5">
      {trip ? (
        <div className="flex items-center gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-emerald-600" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 12.5 4.5 4.5L19 7.5" />
          </svg>
          <p className="text-sm font-medium text-emerald-800">Trip saved</p>
          <p className="ml-auto text-xs font-medium capitalize text-emerald-700">{trip.status.toLowerCase().replace("_", " ")}</p>
        </div>
      ) : (
        <button type="button" onClick={onSave} disabled={isSaving} className="btn btn-secondary w-full py-2.5">
          {isSaving ? <span aria-hidden="true" className="spinner" /> : (
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 3h12v18l-6-4-6 4Z" />
            </svg>
          )}
          {isSaving ? "Saving trip…" : "Save this trip"}
        </button>
      )}
      {error ? <p role="alert" className="alert-error mt-2">{error}</p> : null}
    </section>
  );
}
