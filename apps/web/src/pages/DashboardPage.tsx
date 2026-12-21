import { useRef, useState } from "react";
import type { ComputedRoute, LocationResult } from "@gosmart/shared";
import { reverseGeocode } from "../api/places";
import { computeRoute } from "../api/routes";
import { BrandMark } from "../components/BrandMark";
import { MapView } from "../components/map/MapView";
import { useAuth } from "../features/auth/useAuth";
import {
  PlaceSearchPanel,
  type WaypointSelection,
} from "../features/places/PlaceSearchPanel";
import type { OriginPosition } from "../components/map/geolocation";
import { RouteSummary } from "../features/routes/RouteSummary";

type SelectedLocation = LocationResult & { accuracyMeters?: number };

export function DashboardPage() {
  const { user, logout } = useAuth();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [origin, setOrigin] = useState<SelectedLocation | null>(null);
  const [destination, setDestination] = useState<LocationResult | null>(null);
  const [waypoints, setWaypoints] = useState<WaypointSelection[]>([]);
  const [route, setRoute] = useState<ComputedRoute | null>(null);
  const [routeStatus, setRouteStatus] = useState<"idle" | "loading" | "error">("idle");
  const [routeError, setRouteError] = useState<string | null>(null);
  const routeRequestRef = useRef(0);
  const waypointIdRef = useRef(0);

  async function handleLogout() {
    setIsLoggingOut(true);
    setLogoutError(null);
    try {
      await logout();
    } catch {
      setLogoutError("We couldn't sign you out. Please try again.");
    } finally {
      setIsLoggingOut(false);
    }
  }

  function invalidateRoute() {
    routeRequestRef.current += 1;
    setRoute(null);
    setRouteStatus("idle");
    setRouteError(null);
  }

  function changeOrigin(location: SelectedLocation | null) {
    invalidateRoute();
    setOrigin(location);
  }

  function changeDestination(location: LocationResult | null) {
    invalidateRoute();
    setDestination(location);
  }

  function handleMapOrigin(position: OriginPosition, source: "gps" | "manual") {
    invalidateRoute();
    const temporary: SelectedLocation = {
      id: `${source}:${position.latitude},${position.longitude}`,
      label: source === "gps" ? "Current location" : "Selected location",
      latitude: position.latitude,
      longitude: position.longitude,
      resultType: source,
      ...(position.accuracyMeters === undefined
        ? {}
        : { accuracyMeters: position.accuracyMeters }),
    };
    setOrigin(temporary);

    void reverseGeocode(position.latitude, position.longitude)
      .then((location) => {
        if (!location) return;
        setOrigin((current) =>
          current?.id === temporary.id
            ? {
                ...location,
                ...(current.accuracyMeters === undefined
                  ? {}
                  : { accuracyMeters: current.accuracyMeters }),
              }
            : current,
        );
      })
      .catch(() => {
        // The selected coordinates remain usable when an address lookup fails.
      });
  }

  function addWaypoint() {
    if (waypoints.length >= 8) return;
    invalidateRoute();
    waypointIdRef.current += 1;
    setWaypoints((current) => [
      ...current,
      { id: `waypoint-${waypointIdRef.current}`, location: null },
    ]);
  }

  function removeWaypoint(id: string) {
    invalidateRoute();
    setWaypoints((current) => current.filter((waypoint) => waypoint.id !== id));
  }

  function moveWaypoint(id: string, direction: -1 | 1) {
    invalidateRoute();
    setWaypoints((current) => {
      const index = current.findIndex((waypoint) => waypoint.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const reordered = [...current];
      const [item] = reordered.splice(index, 1);
      if (!item) return current;
      reordered.splice(target, 0, item);
      return reordered;
    });
  }

  function changeWaypoint(id: string, location: LocationResult | null) {
    invalidateRoute();
    setWaypoints((current) =>
      current.map((waypoint) =>
        waypoint.id === id ? { ...waypoint, location } : waypoint,
      ),
    );
  }

  async function handleGetDirections() {
    if (!origin || !destination || waypoints.some(({ location }) => !location)) return;
    const requestId = routeRequestRef.current + 1;
    routeRequestRef.current = requestId;
    setRouteStatus("loading");
    setRouteError(null);
    try {
      const result = await computeRoute({
        origin,
        destination,
        waypoints: waypoints.map(({ location }) => location!),
      });
      if (routeRequestRef.current !== requestId) return;
      setRoute(result);
      setRouteStatus("idle");
    } catch (error) {
      if (routeRequestRef.current !== requestId) return;
      setRouteStatus("error");
      setRouteError(
        error instanceof Error && error.message
          ? error.message
          : "Route calculation is temporarily unavailable.",
      );
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
          <BrandMark />
          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={isLoggingOut}
            className="rounded-md px-4 py-2 text-sm font-medium text-blue-600 transition hover:bg-blue-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:text-slate-400"
          >
            {isLoggingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </header>

      <div className="mx-auto max-w-screen-2xl px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
        <section className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-sm text-slate-500">Your GoSmart dashboard</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
              Hi, {user?.name}.
            </h1>
            <p className="mt-1 text-sm text-slate-600 sm:text-base">
              Explore St. John's while trip planning is being prepared.
            </p>
          </div>
          <p className="text-sm font-medium text-slate-600">
            Authenticated as {user?.email}
          </p>
        </section>

        {logoutError ? (
          <p
            role="alert"
            className="mt-6 max-w-lg rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            {logoutError}
          </p>
        ) : null}

        <PlaceSearchPanel
          origin={origin}
          destination={destination}
          onOriginChange={changeOrigin}
          onDestinationChange={changeDestination}
          waypoints={waypoints}
          onAddWaypoint={addWaypoint}
          onRemoveWaypoint={removeWaypoint}
          onMoveWaypoint={moveWaypoint}
          onWaypointChange={changeWaypoint}
          onGetDirections={() => void handleGetDirections()}
          canGetDirections={
            Boolean(origin && destination) &&
            waypoints.every(({ location }) => Boolean(location))
          }
          isRouting={routeStatus === "loading"}
        />

        {routeError ? (
          <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {routeError}
          </p>
        ) : null}

        <MapView
          origin={origin}
          destination={destination}
          waypoints={waypoints.flatMap(({ location }) =>
            location ? [location] : [],
          )}
          route={route}
          onOriginChange={handleMapOrigin}
          className="mt-4 h-[calc(100vh-20rem)] min-h-[28rem] rounded-xl border border-slate-200 shadow-sm"
        />

        {route ? <RouteSummary route={route} /> : null}
      </div>
    </main>
  );
}
