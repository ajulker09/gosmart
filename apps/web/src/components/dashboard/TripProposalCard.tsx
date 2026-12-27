import type { ConstraintEvaluation, ConstraintStatus, LocationResult, TripProposal } from "@gosmart/shared";
import { formatDistance, formatDuration } from "../../features/routes/routeFormat";

function formatProposalClock(iso: string, timeZone?: string | null): string {
  const date = new Date(iso);
  try {
    return new Intl.DateTimeFormat([], {
      ...(timeZone ? { timeZone } : {}),
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
}

const constraintStyles: Record<ConstraintStatus, { label: string; badge: string; icon: string; path: string }> = {
  satisfied: { label: "Met", badge: "bg-emerald-50 text-emerald-700", icon: "text-emerald-600", path: "m5 12.5 4.5 4.5L19 7.5" },
  violated: { label: "Not met", badge: "bg-red-50 text-red-700", icon: "text-red-600", path: "M7 7l10 10M17 7 7 17" },
  unknown: { label: "Unverified", badge: "bg-amber-50 text-amber-800", icon: "text-amber-600", path: "M12 8v5M12 16.5h.01" },
  not_applicable: { label: "N/A", badge: "bg-slate-100 text-slate-600", icon: "text-slate-400", path: "M7 12h10" },
};

const feasibilityStyles = {
  feasible: { label: "Feasible", badge: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  infeasible: { label: "Needs changes", badge: "bg-red-50 text-red-700 ring-red-200" },
  unknown: { label: "Needs review", badge: "bg-amber-50 text-amber-800 ring-amber-200" },
};

function ConstraintRow({ item }: { item: ConstraintEvaluation }) {
  const style = constraintStyles[item.status];
  return (
    <li className="flex items-start gap-2.5 px-3 py-2.5">
      <svg aria-hidden="true" viewBox="0 0 24 24" className={`mt-0.5 h-4 w-4 shrink-0 ${style.icon}`} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d={style.path} />
      </svg>
      <p className="min-w-0 flex-1 text-[13px] leading-5 break-words text-slate-800">
        {`${item.strength === "hard" ? "Required" : "Preference"}: ${item.explanation}`}
      </p>
      <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${style.badge}`}>{style.label}</span>
    </li>
  );
}

function ItineraryStop({ location, marker, detail, last = false }: {
  location: LocationResult;
  marker: string;
  detail?: string | undefined;
  last?: boolean;
}) {
  const title = location.name ?? location.label;
  const address = location.label.startsWith(`${title}, `) ? location.label.slice(title.length + 2) : location.label;
  return (
    <li className="relative flex gap-3 pb-3 last:pb-0">
      {last ? null : <span aria-hidden="true" className="absolute top-4 bottom-0 left-[5px] w-px bg-slate-200" />}
      <span aria-hidden="true" className={`relative mt-1 h-[11px] w-[11px] shrink-0 rounded-full ring-2 ring-white ${marker}`} />
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-5 font-medium break-words text-slate-900">{title}</p>
        {title !== location.label ? <p className="truncate text-xs leading-4 text-slate-500" title={location.label}>{address}</p> : null}
      </div>
      {detail ? <span className="shrink-0 text-xs leading-5 text-slate-500 tabular-nums">{detail}</span> : null}
    </li>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string | undefined }) {
  return (
    <div className="min-w-0 rounded-lg bg-slate-50 px-2.5 py-1.5">
      <dt className="text-[11px] font-medium text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm font-semibold text-slate-900 tabular-nums" title={hint}>{value}</dd>
    </div>
  );
}

export function TripProposalActions({ proposal, disabled, isWorking, onConfirm, onReject }: {
  proposal: TripProposal;
  disabled: boolean;
  isWorking: boolean;
  onConfirm: (acknowledgeUnknownConstraints: boolean) => void;
  onReject: () => void;
}) {
  return (
    <div role="group" aria-label="Trip proposal actions" className="mb-2 flex flex-wrap gap-2 sm:mb-3 [&>button]:py-1.5 sm:[&>button]:py-2">
      {proposal.feasibility === "infeasible" ? null : proposal.requiresUnknownAcknowledgement ? (
        <button type="button" disabled={disabled} onClick={() => onConfirm(true)} className="btn flex-1 bg-amber-600 text-white shadow-xs hover:bg-amber-700 disabled:bg-slate-200 disabled:text-slate-500">
          {isWorking ? <span aria-hidden="true" className="spinner" /> : null}
          Acknowledge unverified constraints and confirm
        </button>
      ) : (
        <button type="button" disabled={disabled} onClick={() => onConfirm(false)} className="btn btn-primary flex-1">
          {isWorking ? <span aria-hidden="true" className="spinner" /> : null}
          Confirm trip
        </button>
      )}
      <button type="button" disabled={disabled} onClick={onReject} className={`btn btn-secondary ${proposal.feasibility === "infeasible" ? "flex-1" : ""}`}>Reject</button>
    </div>
  );
}

export function TripProposalCard({ proposal }: { proposal: TripProposal }) {
  const feasibility = proposal.feasibility ? feasibilityStyles[proposal.feasibility] : null;
  const constraints = proposal.constraintEvaluations ?? [];
  const stopDurations = proposal.stopDurations ?? [];
  const unmatchedStops = stopDurations.slice(proposal.waypoints.length);
  const hasDetour = (proposal.detourDistanceMeters ?? 0) >= 50 || (proposal.detourDurationSeconds ?? 0) >= 30;
  const conflict = proposal.conflicts?.[0];

  return (
    <section aria-label="AI trip proposal" className="card mt-4 overflow-hidden">
      <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900">Trip proposal</h3>
          <p className="text-xs text-slate-500">Revision {proposal.revision} · Previewing on the map</p>
        </div>
        {feasibility ? (
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${feasibility.badge}`}>{feasibility.label}</span>
        ) : null}
      </header>

      <div className="space-y-3.5 p-4">
        <ol aria-label="Proposed stops">
          <ItineraryStop location={proposal.origin} marker="bg-blue-600" />
          {proposal.waypoints.map((waypoint, index) => {
            const stop = stopDurations[index];
            const seconds = stop?.durationSeconds ?? waypoint.estimatedStopDurationSeconds;
            return (
              <ItineraryStop
                key={`${waypoint.id}-${index}`}
                location={waypoint}
                marker="bg-amber-500"
                detail={seconds > 0 ? `${stop?.isEstimate ? "~" : ""}${formatDuration(seconds)} stop` : undefined}
              />
            );
          })}
          <ItineraryStop location={proposal.destination} marker="bg-red-600" last />
        </ol>

        {unmatchedStops.length > 0 ? (
          <p className="text-xs leading-5 text-slate-600">
            Time at stops: {unmatchedStops.map((stop) => `${stop.name} ${Math.round(stop.durationSeconds / 60)} min${stop.isEstimate ? " estimate" : ""}`).join(" · ")}
          </p>
        ) : null}

        <dl className="grid grid-cols-2 gap-1.5">
          <Metric label="Distance" value={formatDistance(proposal.totalDistanceMeters)} />
          <Metric label="Driving" value={formatDuration(proposal.estimatedDrivingDurationSeconds)} />
          {proposal.estimatedTripDurationSeconds !== undefined ? (
            <Metric label="Total trip" value={formatDuration(proposal.estimatedTripDurationSeconds)} />
          ) : null}
          {proposal.estimatedTripDurationSeconds !== undefined && proposal.estimatedArrivalAt ? (
            <Metric
              label="Est. arrival"
              value={formatProposalClock(proposal.estimatedArrivalAt, proposal.timezone)}
              hint={proposal.timezone ?? undefined}
            />
          ) : null}
        </dl>

        {hasDetour ? (
          <p className="text-xs leading-5 text-slate-600">
            <span className="font-medium text-slate-700">Detour</span>{" "}
            {proposal.detourDistanceMeters != null ? `${Math.round(proposal.detourDistanceMeters / 100) / 10} km` : "—"}
            {proposal.detourDurationSeconds != null ? ` · ${Math.round(proposal.detourDurationSeconds / 60)} min extra driving` : ""}
          </p>
        ) : null}

        {constraints.length > 0 ? (
          <div>
            <h4 className="mb-2 text-xs font-semibold text-slate-700">Constraints</h4>
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {constraints.map((item) => <ConstraintRow key={item.constraintId} item={item} />)}
            </ul>
          </div>
        ) : null}

        {conflict ? (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5">
            <p className="text-xs font-semibold text-red-800">Conflict</p>
            <p className="mt-0.5 text-[13px] leading-5 text-red-700">{conflict.explanation}</p>
          </div>
        ) : null}

        {proposal.assumptions.length > 0 && constraints.length > 0 ? (
          <p className="text-xs leading-5 text-slate-500">{proposal.assumptions.join(" ")}</p>
        ) : null}
      </div>
    </section>
  );
}
