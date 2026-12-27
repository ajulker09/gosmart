import type { useLiveNavigation } from "./useLiveNavigation";

type LiveNavigationState = ReturnType<typeof useLiveNavigation>;

function distance(value: number) {
  return value < 1_000 ? `${Math.round(value)} m` : `${(value / 1_000).toFixed(1)} km`;
}

function duration(value: number) {
  const minutes = value <= 0 ? 0 : Math.max(1, Math.ceil(value / 60));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

function NavigationIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 11 21 3l-8 18-2-8-8-2Z" />
    </svg>
  );
}

export function NavigationOverlay({ navigation }: { navigation: LiveNavigationState }) {
  const progress = navigation.progress;
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-3 bottom-12 z-10 sm:bottom-10 mx-auto flex max-w-md items-center gap-3 rounded-xl bg-slate-900/95 px-3 py-2.5 text-white shadow-float sm:px-3.5 sm:py-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-blue-600">
        <NavigationIcon />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm leading-5 font-semibold">
          {navigation.isRerouting ? "Updating route…" : progress?.upcomingInstruction?.text ?? "Follow the highlighted route"}
        </p>
        <p className="text-xs leading-5 text-slate-300 tabular-nums">
          {progress ? `${duration(progress.remainingDurationSeconds)} · ${distance(progress.remainingDistanceMeters)} remaining` : "Locating…"}
        </p>
      </div>
    </div>
  );
}

export function LiveNavigationPanel({ navigation }: { navigation: LiveNavigationState }) {
  return (
    <section aria-label="Live navigation" className="border-b border-slate-200 px-4 pb-4">
      {navigation.isActive ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-blue-700">
                <NavigationIcon className="h-3.5 w-3.5" />
                Navigating
              </p>
              <h2 className="mt-1 text-base leading-6 font-semibold text-slate-900">
                {navigation.progress?.upcomingInstruction?.text ?? "Follow the highlighted route"}
              </h2>
            </div>
            <button type="button" onClick={navigation.stop} className="btn shrink-0 border border-red-200 bg-white px-3 py-1.5 text-red-700 hover:bg-red-50">
              End navigation
            </button>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
              <p className="text-xs font-medium text-slate-500">Remaining</p>
              <p className="text-sm font-semibold text-slate-900 tabular-nums">{navigation.progress ? distance(navigation.progress.remainingDistanceMeters) : "Locating…"}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
              <p className="text-xs font-medium text-slate-500">ETA</p>
              <p className="text-sm font-semibold text-slate-900 tabular-nums">{navigation.progress ? duration(navigation.progress.remainingDurationSeconds) : "Locating…"}</p>
            </div>
          </div>
          {navigation.isRerouting ? (
            <p role="status" className="mt-3 flex items-center gap-2 text-sm font-medium text-blue-700">
              <span aria-hidden="true" className="spinner" />
              Updating route…
            </p>
          ) : null}
          {import.meta.env.DEV && navigation.useSimulator ? (
            <button
              type="button"
              onClick={() => void navigation.triggerWrongTurn()}
              disabled={navigation.isPreparingWrongTurn || navigation.isRerouting}
              className="btn mt-3 w-full border border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100 disabled:opacity-60"
            >
              {navigation.isPreparingWrongTurn
                ? "Finding alternative road…"
                : "Simulate wrong turn"}
            </button>
          ) : null}
        </div>
      ) : navigation.isArrived ? (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-center">
          <p className="text-base font-semibold text-emerald-800">Destination reached</p>
          <p className="mt-0.5 text-sm text-emerald-700">Navigation has finished.</p>
        </div>
      ) : (
        <>
          <button type="button" onClick={() => void navigation.start()} className="btn btn-primary w-full py-2.5">
            <NavigationIcon />
            Start navigation
          </button>
          {import.meta.env.DEV ? (
            <div className="mt-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-2.5">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
                <input type="checkbox" className="accent-blue-600" checked={navigation.useSimulator} onChange={(event) => navigation.setUseSimulator(event.target.checked)} />
                Development driving simulator
              </label>
              {navigation.useSimulator ? (
                <div className="mt-2.5 space-y-3">
                  <label className="block text-xs text-slate-600">
                    Speed: {navigation.simulatorSpeedKph} km/h
                    <input aria-label="Simulator speed" className="mt-1 w-full accent-blue-600" type="range" min="10" max="120" step="10" value={navigation.simulatorSpeedKph} onChange={(event) => navigation.setSimulatorSpeedKph(Number(event.target.value))} />
                  </label>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      {navigation.statusMessage && !navigation.isArrived ? (
        <p role="status" className="mt-3 text-sm font-medium text-slate-700">
          {navigation.statusMessage}
        </p>
      ) : null}
      {navigation.error ? <p role="alert" className="alert-error mt-3">{navigation.error}</p> : null}
    </section>
  );
}
