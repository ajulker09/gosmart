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

export function PlaceSearchPanel(props: PlaceSearchPanelProps) {
  return (
    <section
      aria-label="Choose trip locations"
      className={
        props.className ??
        "mt-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      }
    >
      <div
        className={
          props.stacked ? "flex flex-col gap-3" : "flex flex-col gap-3 md:flex-row"
        }
      >
        <PlaceSearchField
          label="Origin"
          placeholder="Search for a starting place"
          value={props.origin}
          onSelect={props.onOriginChange}
        />
        <PlaceSearchField
          label="Destination"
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
            placeholder="Search for an intermediate stop"
            value={waypoint.location}
            onSelect={(location) => props.onWaypointChange(waypoint.id, location)}
          />
          <div className="flex h-11 shrink-0 overflow-hidden rounded-md border border-slate-300 bg-white">
            <button
              type="button"
              aria-label={`Move stop ${index + 1} up`}
              disabled={index === 0}
              onClick={() => props.onMoveWaypoint(waypoint.id, -1)}
              className="px-3 text-slate-600 hover:bg-slate-50 disabled:text-slate-300"
            >
              ↑
            </button>
            <button
              type="button"
              aria-label={`Move stop ${index + 1} down`}
              disabled={index === props.waypoints.length - 1}
              onClick={() => props.onMoveWaypoint(waypoint.id, 1)}
              className="border-l border-slate-200 px-3 text-slate-600 hover:bg-slate-50 disabled:text-slate-300"
            >
              ↓
            </button>
            <button
              type="button"
              aria-label={`Remove stop ${index + 1}`}
              onClick={() => props.onRemoveWaypoint(waypoint.id)}
              className="border-l border-slate-200 px-3 text-red-600 hover:bg-red-50"
            >
              ×
            </button>
          </div>
        </div>
      ))}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={props.onAddWaypoint}
          disabled={props.waypoints.length >= 8}
          className="rounded-md px-3 py-2 text-sm font-medium text-blue-600 hover:bg-blue-50 disabled:text-slate-400"
        >
          + Add stop
        </button>
        <button
          type="button"
          onClick={props.onGetDirections}
          disabled={!props.canGetDirections || props.isRouting}
          className="min-w-36 rounded-md bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          {props.isRouting ? "Calculating…" : "Get directions"}
        </button>
      </div>
    </section>
  );
}
