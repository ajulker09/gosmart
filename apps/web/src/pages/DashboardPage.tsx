import { useEffect, useRef, useState } from "react";
import type { ComputedRoute, LocationResult, SavedTrip, TripProposal, TripStatus, TripStopInput } from "@gosmart/shared";
import { reverseGeocode } from "../api/places";
import { computeRoute } from "../api/routes";
import { MapView } from "../components/map/MapView";
import { AiChatPanel } from "../components/dashboard/AiChatPanel";
import { DashboardHeader } from "../components/dashboard/DashboardHeader";
import { useAuth } from "../features/auth/useAuth";
import {
  PlaceSearchPanel,
  type WaypointSelection,
} from "../features/places/PlaceSearchPanel";
import type { OriginPosition } from "../components/map/geolocation";
import { RouteSummary } from "../features/routes/RouteSummary";
import { LiveNavigationPanel } from "../features/navigation/LiveNavigationPanel";
import { useLiveNavigation } from "../features/navigation/useLiveNavigation";
import { markTripStopVisited, saveTrip, updateTripStatus } from "../api/trips";
import { HistoryPanel } from "../features/trips/HistoryPanel";
import { TripActions } from "../features/trips/TripActions";

type SelectedLocation = LocationResult & { accuracyMeters?: number };

function sameCoordinates(
  first: { latitude: number; longitude: number },
  second: { latitude: number; longitude: number },
) {
  return (
    Math.abs(first.latitude - second.latitude) < 1e-6 &&
    Math.abs(first.longitude - second.longitude) < 1e-6
  );
}

function savedTripMatchesLocations(
  trip: SavedTrip,
  origin: LocationResult,
  destination: LocationResult,
  waypoints: WaypointSelection[],
) {
  const locations = [
    origin,
    ...waypoints.flatMap(({ location }) => (location ? [location] : [])),
    destination,
  ];
  return (
    trip.stops.length === locations.length &&
    trip.stops.every((stop, index) => {
      const location = locations[index];
      return location !== undefined && sameCoordinates(stop, location);
    })
  );
}

export function DashboardPage() {
  const { user, logout } = useAuth();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [origin, setOrigin] = useState<SelectedLocation | null>(null);
  const [gpsLocation, setGpsLocation] = useState<LocationResult | null>(null);
  const [manualQuery, setManualQuery] = useState("");
  const [destination, setDestination] = useState<LocationResult | null>(null);
  const [waypoints, setWaypoints] = useState<WaypointSelection[]>([]);
  const [route, setRoute] = useState<ComputedRoute | null>(null);
  const [routeStatus, setRouteStatus] = useState<"idle" | "loading" | "error">("idle");
  const [routeError, setRouteError] = useState<string | null>(null);
  const [savedTrip, setSavedTrip] = useState<SavedTrip | null>(null);
  const [tripStatus, setTripStatus] = useState<"idle" | "saving">("idle");
  const [tripError, setTripError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const routeRequestRef = useRef(0);
  const waypointIdRef = useRef(0);
  const confirmationKeyRef = useRef(crypto.randomUUID());
  const savedTripRef = useRef<SavedTrip | null>(null);
  const statusQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [activeTab, setActiveTab] = useState<"chat" | "directions">(
    "directions",
  );
  const selectedWaypoints = waypoints.flatMap(({ location }) =>
    location ? [location] : [],
  );

  useEffect(() => {
    savedTripRef.current = savedTrip;
  }, [savedTrip]);

  function rememberSavedTrip(trip: SavedTrip | null) {
    savedTripRef.current = trip;
    setSavedTrip(trip);
  }

  function enqueueTripUpdate(update: (trip: SavedTrip) => Promise<SavedTrip>, failureMessage: string) {
    const target = savedTripRef.current;
    if (!target) return Promise.resolve();
    const run = statusQueueRef.current.then(async () => {
      try {
        const updated = await update(target);
        if (savedTripRef.current?.tripId === target.tripId) {
          rememberSavedTrip(updated);
          setTripError(null);
        }
      } catch {
        if (savedTripRef.current?.tripId === target.tripId) {
          setTripError(failureMessage);
        }
      }
    });
    statusQueueRef.current = run;
    return run;
  }

  function transitionSavedTrip(status: Extract<TripStatus, "IN_PROGRESS" | "COMPLETED" | "CANCELLED">) {
    const current = savedTripRef.current;
    if (!current) return Promise.resolve();
    if (current.status === status) return Promise.resolve();
    if (status === "CANCELLED" && current.status !== "IN_PROGRESS" && current.status !== "PLANNED") {
      return Promise.resolve();
    }
    return enqueueTripUpdate(
      (trip) => updateTripStatus(trip.tripId, status),
      `The trip could not be marked ${status.toLowerCase().replace("_", " ")}.`,
    );
  }

  function persistReachedStop(waypointIndex: number) {
    return enqueueTripUpdate(
      (trip) => markTripStopVisited(trip.tripId, waypointIndex + 1),
      "The intermediate stop could not be recorded.",
    );
  }

  const navigation = useLiveNavigation({
    route,
    destination,
    waypoints: selectedWaypoints,
    onNavigationStart: () => transitionSavedTrip("IN_PROGRESS"),
    onNavigationEnd: () => void transitionSavedTrip("CANCELLED"),
    onDestinationReached: () => void transitionSavedTrip("COMPLETED"),
    onStopReached: (_waypoint, waypointIndex) => void persistReachedStop(waypointIndex),
    onRouteChange: setRoute,
  });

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
    navigation.stop();
    routeRequestRef.current += 1;
    setRoute(null);
    setRouteStatus("idle");
    setRouteError(null);
    rememberSavedTrip(null);
    setTripError(null);
    confirmationKeyRef.current = crypto.randomUUID();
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
    if (source === "gps") {
      setGpsLocation({
        id: temporary.id,
        label: temporary.label,
        latitude: position.latitude,
        longitude: position.longitude,
        resultType: "gps",
      });
    }

    void reverseGeocode(position.latitude, position.longitude)
      .then((location) => {
        if (!location) return;
        setOrigin((current) =>
          current?.id === temporary.id
            ? {
                ...location,
                latitude: source === "gps" ? position.latitude : location.latitude,
                longitude: source === "gps" ? position.longitude : location.longitude,
                ...(current.accuracyMeters === undefined
                  ? {}
                  : { accuracyMeters: current.accuracyMeters }),
              }
            : current,
        );
        if (source === "gps") {
          setGpsLocation((current) =>
            current?.id === temporary.id
              ? { ...current, label: location.label, ...(location.name ? { name: location.name } : {}) }
              : current,
          );
        }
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
      const currentSavedTrip = savedTripRef.current;
      const matchesSavedTrip =
        currentSavedTrip !== null &&
        origin !== null &&
        destination !== null &&
        savedTripMatchesLocations(currentSavedTrip, origin, destination, waypoints);
      if (!matchesSavedTrip) {
        rememberSavedTrip(null);
        confirmationKeyRef.current = crypto.randomUUID();
      }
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

  function tripStop(location: LocationResult, type: TripStopInput["type"]): TripStopInput {
    return {
      type,
      name: location.name ?? location.label,
      ...(location.label ? { address: location.label } : {}),
      latitude: location.latitude,
      longitude: location.longitude,
      ...(location.id ? { providerPlaceId: location.id } : {}),
      estimatedDurationSeconds: 0,
    };
  }

  function handleAiProposal(proposal: TripProposal | null) {
    if (!proposal) return;
    navigation.stop();
    setOrigin(proposal.origin);
    setDestination(proposal.destination);
    setWaypoints(proposal.waypoints.map((location, index) => ({ id: `ai-waypoint-${proposal.revision}-${index}`, location })));
    setRoute(proposal.route);
    rememberSavedTrip(null);
    setRouteError(null);
    setRouteStatus("idle");
  }

  async function handleSaveTrip() {
    if (!route || !origin || !destination || waypoints.some(({ location }) => !location)) return;
    if (savedTripRef.current) return;
    setTripStatus("saving");
    setTripError(null);
    try {
      const trip = await saveTrip({
        confirmationKey: confirmationKeyRef.current,
        totalDistanceMeters: Math.round(route.distanceMeters),
        estimatedDurationSeconds: Math.round(route.durationSeconds),
        stops: [
          tripStop(origin, "ORIGIN"),
          ...waypoints.map(({ location }) => tripStop(location!, "WAYPOINT")),
          tripStop(destination, "DESTINATION"),
        ],
      });
      rememberSavedTrip(trip);
    } catch {
      setTripError("The trip could not be saved. Please try again.");
    } finally {
      setTripStatus("idle");
    }
  }

  async function handleReopenTrip(trip: SavedTrip) {
    const locations = trip.stops.map<LocationResult>((stop) => ({
      id: stop.providerPlaceId ?? stop.stopId,
      label: stop.address ?? stop.name,
      name: stop.name,
      latitude: stop.latitude,
      longitude: stop.longitude,
      resultType: "saved-trip",
    }));
    const nextOrigin = locations[0];
    const nextDestination = locations.at(-1);
    if (!nextOrigin || !nextDestination) return;
    const nextWaypoints = locations.slice(1, -1).map((location, index) => ({
      id: `history-waypoint-${index}`,
      location,
    }));
    navigation.stop();
    setOrigin(nextOrigin);
    setDestination(nextDestination);
    setWaypoints(nextWaypoints);
    rememberSavedTrip(trip);
    setTripError(null);
    setHistoryOpen(false);
    setActiveTab("directions");
    const requestId = routeRequestRef.current + 1;
    routeRequestRef.current = requestId;
    setRouteStatus("loading");
    setRouteError(null);
    try {
      const result = await computeRoute({ origin: nextOrigin, destination: nextDestination, waypoints: locations.slice(1, -1) });
      if (routeRequestRef.current === requestId) {
        setRoute(result);
        setRouteStatus("idle");
      }
    } catch {
      if (routeRequestRef.current === requestId) {
        setRoute(null);
        setRouteStatus("error");
        setRouteError("The saved trip route could not be recalculated.");
      }
    }
  }

  return (
    <main className="flex h-screen min-h-[36rem] flex-col overflow-hidden bg-slate-50 text-slate-900">
      <DashboardHeader
        user={user}
        isLoggingOut={isLoggingOut}
        logoutError={logoutError}
        onLogout={() => void handleLogout()}
        onHistory={() => setHistoryOpen(true)}
      />
      <h1 className="sr-only">Hi, {user?.name}.</h1>
      <p className="sr-only">Authenticated as {user?.email}</p>

      <div className="grid min-h-0 flex-1 grid-rows-[45%_55%] lg:grid-cols-[minmax(0,7fr)_minmax(22rem,3fr)] lg:grid-rows-1">
        <section aria-label="Interactive map" className="relative min-h-0 min-w-0 bg-slate-100">
          <MapView
            origin={origin}
            destination={destination}
            waypoints={selectedWaypoints}
            route={navigation.isActive || navigation.isArrived ? navigation.remainingRoute : route}
            navigationPosition={navigation.position}
            isNavigating={navigation.isActive || navigation.isArrived}
            onOriginChange={handleMapOrigin}
            className="h-full w-full"
          />
        </section>

        <aside aria-label="GoSmart planning panel" className="flex min-h-0 min-w-0 flex-col border-t border-slate-200 bg-white lg:border-t-0 lg:border-l">
          {historyOpen ? (
            <HistoryPanel
              onClose={() => setHistoryOpen(false)}
              onDelete={(tripId) => {
                if (savedTripRef.current?.tripId === tripId) rememberSavedTrip(null);
              }}
              onReopen={(trip) => void handleReopenTrip(trip)}
            />
          ) : (
            <>
          <div role="tablist" aria-label="Planning tools" className="grid h-12 shrink-0 grid-cols-2 border-b border-slate-200 px-3">
            <button
              type="button"
              role="tab"
              id="chat-tab"
              aria-controls="chat-panel"
              aria-selected={activeTab === "chat"}
              onClick={() => setActiveTab("chat")}
              className={`relative text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 ${
                activeTab === "chat"
                  ? "text-blue-700 after:absolute after:right-4 after:bottom-0 after:left-4 after:h-0.5 after:bg-blue-600"
                  : "text-slate-500 hover:text-slate-800"
              }`}
            >
              AI Chat
            </button>
            <button
              type="button"
              role="tab"
              id="directions-tab"
              aria-controls="directions-panel"
              aria-selected={activeTab === "directions"}
              onClick={() => setActiveTab("directions")}
              className={`relative text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 ${
                activeTab === "directions"
                  ? "text-blue-700 after:absolute after:right-4 after:bottom-0 after:left-4 after:h-0.5 after:bg-blue-600"
                  : "text-slate-500 hover:text-slate-800"
              }`}
            >
              Directions
            </button>
          </div>

          <div className="min-h-0 flex-1">
            <div
              id="chat-panel"
              role="tabpanel"
              aria-labelledby="chat-tab"
              hidden={activeTab !== "chat"}
              className="h-full"
            >
              <AiChatPanel
                currentLocation={gpsLocation}
                onProposalChange={handleAiProposal}
                onDirections={(query) => {
                  if (query) {
                    changeDestination(null);
                    setManualQuery(query);
                  }
                  setActiveTab("directions");
                }}
                onTripConfirmed={(trip) => rememberSavedTrip(trip)}
              />
            </div>
            <div
              id="directions-panel"
              role="tabpanel"
              aria-labelledby="directions-tab"
              hidden={activeTab !== "directions"}
              className="h-full overflow-y-auto"
            >
              <PlaceSearchPanel
                origin={origin}
                destination={destination}
                onOriginChange={changeOrigin}
                destinationQuery={manualQuery}
                onDestinationChange={(location) => {
                  setManualQuery("");
                  changeDestination(location);
                }}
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
                className="bg-white p-4"
                stacked
              />

              {routeError ? (
                <p role="alert" className="mx-4 mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  {routeError}
                </p>
              ) : null}

              {route ? (
                <>
                  <TripActions
                    trip={savedTrip}
                    isSaving={tripStatus === "saving"}
                    error={tripError}
                    onSave={() => void handleSaveTrip()}
                  />
                  <LiveNavigationPanel navigation={navigation} />
                  <RouteSummary
                    route={route}
                    className="bg-white"
                    instructionsClassName="p-4"
                  />
                </>
              ) : null}
            </div>
          </div>
            </>
          )}
        </aside>
      </div>
    </main>
  );
}
