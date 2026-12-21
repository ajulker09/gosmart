import type { useLiveNavigation } from "./useLiveNavigation";

type LiveNavigationState = ReturnType<typeof useLiveNavigation>;

function distance(value: number) {
  return value < 1_000 ? `${Math.round(value)} m` : `${(value / 1_000).toFixed(1)} km`;
}

function duration(value: number) {
  const minutes = value <= 0 ? 0 : Math.max(1, Math.ceil(value / 60));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

export function LiveNavigationPanel({ navigation }: { navigation: LiveNavigationState }) {
  return (
    <section aria-label="Live navigation" className="border-b border-slate-200 p-4">
      {navigation.isActive ? (
        <>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">Navigating</p>
              <h2 className="mt-1 text-lg font-semibold text-slate-900">
                {navigation.progress?.upcomingInstruction?.text ?? "Follow the highlighted route"}
              </h2>
            </div>
            <button type="button" onClick={navigation.stop} className="shrink-0 rounded-md border border-red-200 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50">
              End navigation
            </button>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-lg bg-slate-50 p-3">
              <p className="text-xs text-slate-500">Remaining</p>
              <p className="font-semibold text-slate-900">{navigation.progress ? distance(navigation.progress.remainingDistanceMeters) : "Locating…"}</p>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <p className="text-xs text-slate-500">ETA</p>
              <p className="font-semibold text-slate-900">{navigation.progress ? duration(navigation.progress.remainingDurationSeconds) : "Locating…"}</p>
            </div>
          </div>
          {navigation.isRerouting ? <p role="status" className="mt-3 text-sm font-medium text-blue-700">Updating route…</p> : null}
          {import.meta.env.DEV && navigation.useSimulator ? (
            <button
              type="button"
              onClick={() => void navigation.triggerWrongTurn()}
              disabled={navigation.isPreparingWrongTurn || navigation.isRerouting}
              className="mt-3 w-full rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {navigation.isPreparingWrongTurn
                ? "Finding alternative road…"
                : "Simulate wrong turn"}
            </button>
          ) : null}
        </>
      ) : navigation.isArrived ? (
        <div role="status" className="rounded-lg bg-emerald-50 p-4 text-center">
          <p className="text-lg font-semibold text-emerald-800">Destination reached</p>
          <p className="mt-1 text-sm text-emerald-700">Navigation has finished.</p>
        </div>
      ) : (
        <>
          <button type="button" onClick={() => void navigation.start()} className="w-full rounded-md bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700">
            Start navigation
          </button>
          {import.meta.env.DEV ? (
            <div className="mt-4 rounded-lg border border-dashed border-amber-300 bg-amber-50 p-3">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
                <input type="checkbox" checked={navigation.useSimulator} onChange={(event) => navigation.setUseSimulator(event.target.checked)} />
                Development driving simulator
              </label>
              {navigation.useSimulator ? (
                <div className="mt-3 space-y-3">
                  <label className="block text-xs text-slate-700">
                    Speed: {navigation.simulatorSpeedKph} km/h
                    <input aria-label="Simulator speed" className="mt-1 w-full" type="range" min="10" max="120" step="10" value={navigation.simulatorSpeedKph} onChange={(event) => navigation.setSimulatorSpeedKph(Number(event.target.value))} />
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
      {navigation.error ? <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{navigation.error}</p> : null}
    </section>
  );
}
