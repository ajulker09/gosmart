import type { ComputedRoute } from "@gosmart/shared";

function formatDistance(metres: number) {
  return metres < 1_000
    ? `${Math.round(metres)} m`
    : `${(metres / 1_000).toFixed(1)} km`;
}

function formatDuration(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`;
}

export function RouteSummary({
  route,
  className = "mt-4 rounded-xl border border-slate-200 bg-white shadow-sm",
  instructionsClassName = "max-h-72 overflow-y-auto p-4",
}: {
  route: ComputedRoute;
  className?: string;
  instructionsClassName?: string;
}) {
  return (
    <section aria-label="Route directions" className={className}>
      <div className="flex gap-6 border-b border-slate-200 px-4 py-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Distance</p>
          <p className="mt-0.5 font-semibold text-slate-900">{formatDistance(route.distanceMeters)}</p>
        </div>
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Estimated time</p>
          <p className="mt-0.5 font-semibold text-slate-900">{formatDuration(route.durationSeconds)}</p>
        </div>
      </div>
      <div className={instructionsClassName}>
        <h2 className="font-semibold text-slate-900">Directions</h2>
        <ol className="mt-3 space-y-4">
          {route.legs.flatMap((leg, legIndex) =>
            leg.instructions.map((instruction, instructionIndex) => (
              <li key={`${legIndex}-${instructionIndex}`} className="flex gap-3 text-sm">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-50 text-xs font-semibold text-blue-700">
                  {route.legs
                    .slice(0, legIndex)
                    .reduce((count, item) => count + item.instructions.length, 0) +
                    instructionIndex +
                    1}
                </span>
                <div>
                  <p className="text-slate-800">{instruction.text}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{formatDistance(instruction.distanceMeters)}</p>
                </div>
              </li>
            )),
          )}
        </ol>
      </div>
    </section>
  );
}
