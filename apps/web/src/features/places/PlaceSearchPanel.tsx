import type { LocationResult } from "@gosmart/shared";
import { PlaceSearchField } from "./PlaceSearchField";

interface PlaceSearchPanelProps {
  origin: LocationResult | null;
  destinationQuery?: string;
  destination: LocationResult | null;
  onOriginChange: (location: LocationResult | null) => void;
  onDestinationChange: (location: LocationResult | null) => void;
  waypoints: WaypointSelection[];
  onAddWaypoint: () => void;
  onRemoveWaypoint: (id: string) => void;
  onMoveWaypoint: (id: string, direction: -1 | 1) => void;
  onWaypointChange: (id: string, location: LocationResult | null) => void;
  onGetDirections: () => void;
  canGetDirections: boolean;
  isRouting: boolean;
  className?: string;
  stacked?: boolean;
}

export interface WaypointSelection {
  id: string;
  location: LocationResult | null;
}

function StopControlIcon({ path }: { path: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />
    </svg>
  );
}

const stopControl = "grid w-9 place-items-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 disabled:cursor-not-allowed";

export function PlaceSearchPanel(props: PlaceSearchPanelProps) {
  return (
    <section
      aria-label="Choose trip locations"
      className={
        props.className ??
        "card mt-5 p-4"
      }
    >
      <div
        className={
          props.stacked ? "flex flex-col gap-3" : "flex flex-col gap-3 md:flex-row"
        }
      >
        <PlaceSearchField
          label="Origin"
          marker="origin"
          placeholder="Search for a starting place"
          value={props.origin}
          onSelect={props.onOriginChange}
        />
        <PlaceSearchField
          label="Destination"
          marker="destination"
          placeholder="Where do you want to go?"
          initialQuery={props.destinationQuery ?? ""}
          value={props.destination}
          onSelect={props.onDestinationChange}
        />
      </div>

      {props.waypoints.map((waypoint, index) => (
        <div key={waypoint.id} className="mt-3 flex items-end gap-2">
          <PlaceSearchField
            label={`Stop ${index + 1}`}
            marker="stop"
            placeholder="Search for an intermediate stop"
            value={waypoint.location}
            onSelect={(location) => props.onWaypointChange(waypoint.id, location)}
          />
          <div className="flex h-10 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xs">
            <button
              type="button"
              aria-label={`Move stop ${index + 1} up`}
              disabled={index === 0}
              onClick={() => props.onMoveWaypoint(waypoint.id, -1)}
              className={`${stopControl} text-slate-600 hover:bg-slate-50 disabled:text-slate-300`}
            >
              <StopControlIcon path="m6 15 6-6 6 6" />
            </button>
            <button
              type="button"
              aria-label={`Move stop ${index + 1} down`}
              disabled={index === props.waypoints.length - 1}
              onClick={() => props.onMoveWaypoint(waypoint.id, 1)}
              className={`${stopControl} border-l border-slate-200 text-slate-600 hover:bg-slate-50 disabled:text-slate-300`}
            >
              <StopControlIcon path="m6 9 6 6 6-6" />
            </button>
            <button
              type="button"
              aria-label={`Remove stop ${index + 1}`}
              onClick={() => props.onRemoveWaypoint(waypoint.id)}
              className={`${stopControl} border-l border-slate-200 text-slate-500 hover:bg-red-50 hover:text-red-600`}
            >
              <StopControlIcon path="M7 7l10 10M17 7 7 17" />
            </button>
          </div>
        </div>
      ))}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={props.onAddWaypoint}
          disabled={props.waypoints.length >= 8}
          className="btn px-2.5 text-blue-700 hover:bg-blue-50 disabled:text-slate-400"
        >
          <StopControlIcon path="M12 5v14M5 12h14" />
          Add stop
        </button>
        <button
          type="button"
          onClick={props.onGetDirections}
          disabled={!props.canGetDirections || props.isRouting}
          className="btn btn-primary min-w-36 py-2.5"
        >
          {props.isRouting ? <span aria-hidden="true" className="spinner" /> : null}
          {props.isRouting ? "Calculating…" : "Get directions"}
        </button>
      </div>
    </section>
  );
}
