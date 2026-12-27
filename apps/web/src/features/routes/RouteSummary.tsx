import type { ComputedRoute } from "@gosmart/shared";
import { formatDistance, formatDuration } from "./routeFormat";

export function RouteSummary({
  route,
  className = "mt-4 rounded-xl border border-slate-200 bg-white shadow-card",
  instructionsClassName = "max-h-72 overflow-y-auto px-4 pb-4",
}: {
  route: ComputedRoute;
  className?: string;
  instructionsClassName?: string;
}) {
  return (
    <section aria-label="Route directions" className={className}>
      <div className="grid grid-cols-2 gap-2 p-4">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
          <p className="text-xs font-medium text-slate-500">Distance</p>
          <p className="mt-0.5 text-lg leading-6 font-semibold tracking-tight text-slate-900 tabular-nums">{formatDistance(route.distanceMeters)}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
          <p className="text-xs font-medium text-slate-500">Estimated time</p>
          <p className="mt-0.5 text-lg leading-6 font-semibold tracking-tight text-slate-900 tabular-nums">{formatDuration(route.durationSeconds)}</p>
        </div>
      </div>
      <div className={instructionsClassName}>
        <h2 className="text-sm font-semibold text-slate-900">Directions</h2>
        <ol className="mt-3">
          {route.legs.flatMap((leg, legIndex) =>
            leg.instructions.map((instruction, instructionIndex) => (
              <li key={`${legIndex}-${instructionIndex}`} className="group relative flex gap-3 pb-4 text-sm last:pb-0">
                <span aria-hidden="true" className="absolute top-6 bottom-0 left-3 w-px bg-slate-200 group-last:hidden" />
                <span className="relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-[11px] font-semibold text-slate-600 tabular-nums">
                  {route.legs
                    .slice(0, legIndex)
                    .reduce((count, item) => count + item.instructions.length, 0) +
                    instructionIndex +
                    1}
                </span>
                <div className="min-w-0 pt-0.5">
                  <p className="leading-5 text-slate-800">{instruction.text}</p>
                  <p className="mt-0.5 text-xs text-slate-500 tabular-nums">{formatDistance(instruction.distanceMeters)}</p>
                </div>
              </li>
            )),
          )}
        </ol>
      </div>
    </section>
  );
}
