import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComputedRoute, LocationResult, SavedTrip, TripProposal, TripStatus, TripStopInput } from "@gosmart/shared";
import type { ChatLocationPayload } from "../api/ai";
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
import { LiveNavigationPanel, NavigationOverlay } from "../features/navigation/LiveNavigationPanel";
import { useLiveNavigation } from "../features/navigation/useLiveNavigation";
import { markTripStopVisited, saveTrip, updateTripStatus } from "../api/trips";
import { HistoryPanel } from "../features/trips/HistoryPanel";
import { TripActions } from "../features/trips/TripActions";

type SelectedLocation = LocationResult & { accuracyMeters?: number };
type RouteStatus = "idle" | "loading" | "error";

interface ConfirmedTripSnapshot {
  trip: SavedTrip;
  origin: SelectedLocation;
  destination: LocationResult;
  waypoints: WaypointSelection[];
  route: ComputedRoute | null;
  routeStatus: RouteStatus;
  routeError: string | null;
  confirmationKey: string;
}

interface ProposalPreview {
  key: string;
  interruptedRequestId: number;
  previousOrigin: SelectedLocation | null;
  confirmed: ConfirmedTripSnapshot | null;
}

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
  const [gpsLocation, setGpsLocation] = useState<ChatLocationPayload | null>(null);
  const [mapDeferred, setMapDeferred] = useState(false);
  const mapDeferredRef = useRef(false);
  const restorePendingRef = useRef(false);
  const chatMapRef = useRef<{ proposal: TripProposal | null; trip: SavedTrip | null }>({ proposal: null, trip: null });
  const [manualQuery, setManualQuery] = useState("");
  const [destination, setDestination] = useState<LocationResult | null>(null);
  const [waypoints, setWaypoints] = useState<WaypointSelection[]>([]);
  const [route, setRoute] = useState<ComputedRoute | null>(null);
  const [routeStatus, setRouteStatus] = useState<RouteStatus>("idle");
  const [routeError, setRouteError] = useState<string | null>(null);
  const [savedTrip, setSavedTrip] = useState<SavedTrip | null>(null);
  const [tripStatus, setTripStatus] = useState<"idle" | "saving">("idle");
  const [tripError, setTripError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const routeRequestRef = useRef(0);
  const waypointIdRef = useRef(0);
  const confirmationKeyRef = useRef<string>(crypto.randomUUID());
  const savedTripRef = useRef<SavedTrip | null>(null);
  const previewRef = useRef<ProposalPreview | null>(null);
  const dismissChatProposalRef = useRef<(() => void) | null>(null);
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
        const snapshot = previewRef.current?.confirmed;
        if (snapshot?.trip.tripId === target.tripId) snapshot.trip = updated;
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
  const navigatingRef = useRef(false);
  useLayoutEffect(() => {
    navigatingRef.current = navigation.isActive;
  }, [navigation.isActive]);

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

  function deferMap(deferred: boolean) {
    mapDeferredRef.current = deferred;
    setMapDeferred(deferred);
  }

  function dismissProposalPreview() {
    // A conversation restored in the background keeps its proposal until AI Chat is opened.
    if (restorePendingRef.current) {
      chatMapRef.current = { ...chatMapRef.current, trip: null };
      return;
    }
    previewRef.current = null;
    chatMapRef.current = { proposal: null, trip: null };
    deferMap(false);
    dismissChatProposalRef.current?.();
  }

  function invalidateRoute() {
    if (previewRef.current || (mapDeferredRef.current && chatMapRef.current.proposal)) dismissProposalPreview();
    else {
      chatMapRef.current = { ...chatMapRef.current, trip: null };
      if (mapDeferredRef.current) deferMap(false);
    }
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
        capturedAt: new Date().toISOString(),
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

  function clearProposalPreview() {
    const preview = previewRef.current;
    if (!preview) return;
    previewRef.current = null;
    navigation.stop();
    routeRequestRef.current += 1;
    setTripError(null);
    setManualQuery("");

    const confirmed = preview.confirmed;
    if (confirmed) {
      setOrigin(confirmed.origin);
      setDestination(confirmed.destination);
      setWaypoints(confirmed.waypoints);
      setRoute(confirmed.route);
      rememberSavedTrip(confirmed.trip);
      confirmationKeyRef.current = confirmed.confirmationKey;
      setRouteStatus(confirmed.routeStatus);
      setRouteError(confirmed.routeError);
      if (confirmed.routeStatus === "loading") {
        void loadSavedTripRoute(confirmed.origin, confirmed.destination, confirmed.waypoints);
      }
      return;
    }

    setOrigin(preview.previousOrigin);
    setDestination(null);
    setWaypoints([]);
    setRoute(null);
    rememberSavedTrip(null);
    confirmationKeyRef.current = crypto.randomUUID();
    setRouteStatus("idle");
    setRouteError(null);
  }

  function handleAiProposal(proposal: TripProposal | null) {
    chatMapRef.current = { ...chatMapRef.current, proposal };
    if (navigatingRef.current) {
      if (proposal || previewRef.current || mapDeferredRef.current) deferMap(true);
      return;
    }
    if (!proposal) {
      clearProposalPreview();
      return;
    }
    showProposalPreview(proposal);
  }

  function showProposalPreview(proposal: TripProposal, base?: ConfirmedTripSnapshot) {
    const key = `${proposal.proposalId}:${proposal.revision}`;
    const current = previewRef.current;
    if (current?.key === key) return;

    const confirmedTrip = savedTripRef.current;
    previewRef.current = current
      ? { ...current, key }
      : {
          key,
          interruptedRequestId: routeRequestRef.current,
          previousOrigin: base?.origin ?? origin,
          confirmed: base ?? (confirmedTrip && origin && destination
            ? {
                trip: confirmedTrip,
                origin,
                destination,
                waypoints,
                route,
                routeStatus,
                routeError,
                confirmationKey: confirmationKeyRef.current,
              }
            : null),
        };

    navigation.stop();
    routeRequestRef.current += 1;
    confirmationKeyRef.current = crypto.randomUUID();
    setManualQuery("");
    setOrigin(proposal.origin);
    setDestination(proposal.destination);
    setWaypoints(proposal.waypoints.map((location, index) => ({ id: `ai-waypoint-${proposal.revision}-${index}`, location })));
    setRoute(proposal.route);
    rememberSavedTrip(null);
    setTripError(null);
    setRouteError(null);
    setRouteStatus("idle");
  }

  function handleAiTripConfirmed(trip: SavedTrip) {
    chatMapRef.current = { proposal: null, trip };
    if (navigatingRef.current) {
      deferMap(true);
      return;
    }
    if (!previewRef.current) return;
    previewRef.current = null;
    rememberSavedTrip(trip);
    setTripError(null);
  }

  function handleConversationLeave() {
    const hadDeferred = mapDeferredRef.current;
    restorePendingRef.current = false;
    chatMapRef.current = { proposal: null, trip: null };
    if (navigatingRef.current) {
      if (previewRef.current || hadDeferred) deferMap(true);
      return;
    }
    clearProposalPreview();
  }

  function handleConversationRestore(proposal: TripProposal | null, trip: SavedTrip | null) {
    chatMapRef.current = { proposal, trip };
    if (activeTabRef.current !== "chat") {
      restorePendingRef.current = true;
      return;
    }
    if (navigatingRef.current) {
      deferMap(true);
      return;
    }
    applyChatMap();
  }

  function applyChatMap() {
    const { proposal, trip } = chatMapRef.current;
    const preview = previewRef.current;
    if (trip) {
      if (preview) {
        previewRef.current = null;
        setRoute(null);
      }
      const shown = !preview && savedTripRef.current?.tripId === trip.tripId ? null : showSavedTrip(trip);
      if (proposal) showProposalPreview(proposal, shown ?? undefined);
      return;
    }
    if (!proposal) {
      clearProposalPreview();
      return;
    }
    showProposalPreview(proposal);
  }

  const activeTabRef = useRef(activeTab);
  useLayoutEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== "chat" || !restorePendingRef.current) return;
    restorePendingRef.current = false;
    const { proposal, trip } = chatMapRef.current;
    if (proposal || trip) handleConversationRestore(proposal, trip);
    // Show a background-restored conversation on the map once AI Chat is opened.
  }, [activeTab]);

  useEffect(() => {
    if (navigation.isActive || !mapDeferredRef.current) return;
    deferMap(false);
    applyChatMap();
    // Apply the latest chat map state once navigation has ended.
  }, [navigation.isActive]);

  async function handleSaveTrip() {
    if (!route || !origin || !destination || waypoints.some(({ location }) => !location)) return;
    if (savedTripRef.current) return;
    const requestId = routeRequestRef.current;
    const confirmationKey = confirmationKeyRef.current;
    setTripStatus("saving");
    setTripError(null);
    try {
      const trip = await saveTrip({
        confirmationKey,
        totalDistanceMeters: Math.round(route.distanceMeters),
        estimatedDurationSeconds: Math.round(route.durationSeconds),
        stops: [
          tripStop(origin, "ORIGIN"),
          ...waypoints.map(({ location }) => tripStop(location!, "WAYPOINT")),
          tripStop(destination, "DESTINATION"),
        ],
      });
      if (routeRequestRef.current !== requestId) {
        const preview = previewRef.current;
        if (preview && !preview.confirmed && preview.interruptedRequestId === requestId) {
          preview.confirmed = {
            trip, origin, destination, waypoints, route,
            routeStatus: "idle", routeError: null, confirmationKey,
          };
        }
        return;
      }
      if (previewRef.current) dismissProposalPreview();
      rememberSavedTrip(trip);
    } catch {
      if (routeRequestRef.current !== requestId) return;
      setTripError("The trip could not be saved. Please try again.");
    } finally {
      setTripStatus("idle");
    }
  }

  async function loadSavedTripRoute(
    tripOrigin: LocationResult,
    tripDestination: LocationResult,
    tripWaypoints: WaypointSelection[],
  ) {
    const requestId = routeRequestRef.current + 1;
    routeRequestRef.current = requestId;
    setRouteStatus("loading");
    setRouteError(null);
    try {
      const result = await computeRoute({
        origin: tripOrigin,
        destination: tripDestination,
        waypoints: tripWaypoints.flatMap(({ location }) => (location ? [location] : [])),
      });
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

  function showSavedTrip(trip: SavedTrip): ConfirmedTripSnapshot | null {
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
    if (!nextOrigin || !nextDestination) return null;
    const nextWaypoints = locations.slice(1, -1).map((location, index) => ({
      id: `history-waypoint-${index}`,
      location,
    }));
    navigation.stop();
    setManualQuery("");
    setOrigin(nextOrigin);
    setDestination(nextDestination);
    setWaypoints(nextWaypoints);
    rememberSavedTrip(trip);
    setTripError(null);
    void loadSavedTripRoute(nextOrigin, nextDestination, nextWaypoints);
    return {
      trip, origin: nextOrigin, destination: nextDestination, waypoints: nextWaypoints, route: null,
      routeStatus: "loading", routeError: null, confirmationKey: confirmationKeyRef.current,
    };
  }

  function handleReopenTrip(trip: SavedTrip) {
    if (!trip.stops.length) return;
    if (previewRef.current) setRoute(null);
    dismissProposalPreview();
    showSavedTrip(trip);
    setHistoryOpen(false);
    setActiveTab("directions");
  }

  const tabClass = (tab: "chat" | "directions") =>
    `inline-flex h-8 items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
      activeTab === tab
        ? "bg-white text-slate-900 shadow-card"
        : "text-slate-500 hover:text-slate-800"
    }`;

  return (
    <main className="flex h-dvh min-h-[36rem] flex-col overflow-hidden bg-slate-100 text-slate-900">
      <DashboardHeader
        user={user}
        isLoggingOut={isLoggingOut}
        logoutError={logoutError}
        onLogout={() => void handleLogout()}
        onHistory={() => setHistoryOpen(true)}
      />
      <h1 className="sr-only">Hi, {user?.name}.</h1>
      <p className="sr-only">Authenticated as {user?.email}</p>

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,40fr)_minmax(0,60fr)] gap-2 p-2 sm:gap-3 sm:p-3 lg:grid-cols-[minmax(0,7fr)_minmax(23rem,3fr)] lg:grid-rows-1">
        <section aria-label="Interactive map" className="relative min-h-0 min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100 shadow-card">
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
          {navigation.isActive ? <NavigationOverlay navigation={navigation} /> : null}
        </section>

        <aside aria-label="GoSmart planning panel" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
          {historyOpen ? (
            <HistoryPanel
              onClose={() => setHistoryOpen(false)}
              onDelete={(tripId) => {
                if (savedTripRef.current?.tripId === tripId) rememberSavedTrip(null);
                if (previewRef.current?.confirmed?.trip.tripId === tripId) previewRef.current.confirmed = null;
                if (chatMapRef.current.trip?.tripId === tripId) chatMapRef.current = { ...chatMapRef.current, trip: null };
              }}
              onReopen={handleReopenTrip}
            />
          ) : null}
          <div hidden={historyOpen} className={historyOpen ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
            <div className="shrink-0 border-b border-slate-200 px-2.5 py-2 sm:px-4 sm:py-3">
              <div role="tablist" aria-label="Planning tools" className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  role="tab"
                  id="chat-tab"
                  aria-controls="chat-panel"
                  aria-selected={activeTab === "chat"}
                  onClick={() => setActiveTab("chat")}
                  className={tabClass("chat")}
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" className={`h-4 w-4 ${activeTab === "chat" ? "text-blue-600" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />
                  </svg>
                  AI Chat
                </button>
                <button
                  type="button"
                  role="tab"
                  id="directions-tab"
                  aria-controls="directions-panel"
                  aria-selected={activeTab === "directions"}
                  onClick={() => setActiveTab("directions")}
                  className={tabClass("directions")}
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" className={`h-4 w-4 ${activeTab === "directions" ? "text-blue-600" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="6" cy="18" r="2.5" />
                    <circle cx="18" cy="6" r="2.5" />
                    <path d="M8.5 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.5" />
                  </svg>
                  Directions
                </button>
              </div>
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
                  key={user?.userId}
                  {...(user ? { userId: user.userId } : {})}
                  currentLocation={gpsLocation}
                  mapDeferred={mapDeferred}
                  visible={activeTab === "chat" && !historyOpen}
                  onConversationRestore={handleConversationRestore}
                  onConversationLeave={handleConversationLeave}
                  dismissalRef={dismissChatProposalRef}
                  onProposalChange={handleAiProposal}
                  onDirections={(query) => {
                    if (query) {
                      changeDestination(null);
                      setManualQuery(query);
                    }
                    setActiveTab("directions");
                  }}
                  onTripConfirmed={handleAiTripConfirmed}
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
                  <p role="alert" className="alert-error mx-4 mb-4">
                    {routeError}
                  </p>
                ) : null}

                {routeStatus === "loading" && !route ? (
                  <p role="status" className="flex items-center gap-2 border-t border-slate-200 px-4 py-4 text-sm text-slate-500">
                    <span aria-hidden="true" className="spinner text-blue-600" />
                    Calculating your route…
                  </p>
                ) : null}

                {route ? (
                  <div className="border-t border-slate-200">
                    {previewRef.current ? (
                      <button type="button" className="btn btn-secondary m-4" onClick={() => setActiveTab("chat")}>
                        Review trip in AI Chat
                      </button>
                    ) : (
                      <TripActions
                        trip={savedTrip}
                        isSaving={tripStatus === "saving"}
                        error={tripError}
                        onSave={() => { if (!previewRef.current) void handleSaveTrip(); }}
                      />
                    )}
                    <LiveNavigationPanel navigation={navigation} />
                    <RouteSummary
                      route={route}
                      className="bg-white"
                      instructionsClassName="px-4 pb-5"
                    />
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}
