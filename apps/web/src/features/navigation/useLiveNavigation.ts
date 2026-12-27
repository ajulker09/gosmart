import { useCallback, useEffect, useRef, useState } from "react";
import type { ComputedRoute, LocationResult } from "@gosmart/shared";
import { computeRoute } from "../../api/routes";
import {
  getGeolocationErrorMessage,
  isValidOriginPosition,
  type OriginPosition,
} from "../../components/map/geolocation";
import {
  bearingDegrees,
  forwardMatch,
  wrongTurnProbes,
  usableBranch,
  routeGeometryLength,
  simulatedPosition,
  distanceMeters,
  getNavigationProgress,
  positionAlongRoute,
  routeEndpoint,
  type NavigationProgress,
} from "./navigation";

const SIMULATOR_TICK_MS = 250;
const OFF_ROUTE_METERS = 60;
const OFF_ROUTE_SAMPLES = 3;
const REROUTE_COOLDOWN_MS = 20_000;
const ARRIVAL_METERS = 35;

interface UseLiveNavigationOptions {
  route: ComputedRoute | null;
  destination: LocationResult | null;
  waypoints: LocationResult[];
  onDestinationReached?: () => void | Promise<void>;
  onNavigationEnd?: () => void | Promise<void>;
  onNavigationStart?: () => void | Promise<void>;
  onStopReached?: (waypoint: LocationResult, waypointIndex: number) => void | Promise<void>;
  onRouteChange: (route: ComputedRoute) => void;
}

export function useLiveNavigation({
  route,
  destination,
  waypoints,
  onDestinationReached,
  onNavigationEnd,
  onNavigationStart,
  onStopReached,
  onRouteChange,
}: UseLiveNavigationOptions) {
  const [isActive, setIsActive] = useState(false);
  const [isArrived, setIsArrived] = useState(false);
  const [position, setPosition] = useState<OriginPosition | null>(null);
  const [progress, setProgress] = useState<NavigationProgress | null>(null);
  const [remainingRoute, setRemainingRoute] = useState<ComputedRoute | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isRerouting, setIsRerouting] = useState(false);
  const [isPreparingWrongTurn, setIsPreparingWrongTurn] = useState(false);
  const [useSimulator, setUseSimulator] = useState(false);
  const [simulatorSpeedKph, setSimulatorSpeedKph] = useState(40);
  const watchIdRef = useRef<number | null>(null);
  const simulatorTimerRef = useRef<number | null>(null);
  const simulatorDistanceRef = useRef(0);
  const simulatorPathRef = useRef<ComputedRoute | null>(null);
  const deviatingRef = useRef(false);
  const simulatorEnabledRef = useRef(false);
  const routeRef = useRef(route);
  const destinationRef = useRef(destination);
  const waypointsRef = useRef(waypoints);
  const remainingWaypointsRef = useRef(waypoints);
  const routeStopCountRef = useRef(waypoints.length);
  const activeRef = useRef(false);
  const previousPositionRef = useRef<OriginPosition | null>(null);
  const progressRouteRef = useRef<ComputedRoute | null>(null);
  const previousProgressRef = useRef<number | undefined>(undefined);
  const offRouteSamplesRef = useRef(0);
  const lastRerouteRef = useRef(-REROUTE_COOLDOWN_MS);
  const rerouteAbortRef = useRef<AbortController | null>(null);
  const wrongTurnAbortRef = useRef<AbortController | null>(null);
  const rerouteGenerationRef = useRef(0);
  const wrongTurnGenerationRef = useRef(0);
  const onRouteChangeRef = useRef(onRouteChange);
  const onStartRef = useRef(onNavigationStart);
  const onEndRef = useRef(onNavigationEnd);
  const onArrivalRef = useRef(onDestinationReached);
  const onStopReachedRef = useRef(onStopReached);
  const simulatorSpeedRef = useRef(simulatorSpeedKph);

  useEffect(() => void (routeRef.current = route), [route]);
  useEffect(() => void (destinationRef.current = destination), [destination]);
  useEffect(() => void (waypointsRef.current = waypoints), [waypoints]);
  useEffect(() => void (onRouteChangeRef.current = onRouteChange), [onRouteChange]);
  useEffect(() => void (onStartRef.current = onNavigationStart), [onNavigationStart]);
  useEffect(() => void (onEndRef.current = onNavigationEnd), [onNavigationEnd]);
  useEffect(() => void (onArrivalRef.current = onDestinationReached), [onDestinationReached]);
  useEffect(() => void (onStopReachedRef.current = onStopReached), [onStopReached]);
  useEffect(() => void (simulatorSpeedRef.current = simulatorSpeedKph), [simulatorSpeedKph]);

  const stopResources = useCallback(() => {
    if (watchIdRef.current !== null) navigator.geolocation?.clearWatch(watchIdRef.current);
    if (simulatorTimerRef.current !== null) window.clearInterval(simulatorTimerRef.current);
    watchIdRef.current = null;
    simulatorTimerRef.current = null;
    rerouteAbortRef.current?.abort();
    wrongTurnAbortRef.current?.abort();
    rerouteAbortRef.current = null;
    wrongTurnAbortRef.current = null;
    rerouteGenerationRef.current += 1;
    wrongTurnGenerationRef.current += 1;
    setIsRerouting(false);
    setIsPreparingWrongTurn(false);
    offRouteSamplesRef.current = 0;
    deviatingRef.current = false;
  }, []);

  const stop = useCallback(() => {
    const wasActive = activeRef.current;
    activeRef.current = false;
    setIsActive(false);
    setIsArrived(false);
    stopResources();
    setPosition(null);
    setProgress(null);
    setRemainingRoute(null);
    setStatusMessage(null);
    if (wasActive) void onEndRef.current?.();
  }, [stopResources]);

  const finish = useCallback(() => {
    if (!activeRef.current) return;
    activeRef.current = false;
    setIsActive(false);
    setIsArrived(true);
    setStatusMessage("Destination reached");
    stopResources();
    void onArrivalRef.current?.();
  }, [stopResources]);

  const reroute = useCallback(async (current: OriginPosition) => {
    const target = destinationRef.current;
    if (!target || Date.now() - lastRerouteRef.current < REROUTE_COOLDOWN_MS) return;
    lastRerouteRef.current = Date.now();
    rerouteAbortRef.current?.abort();
    const controller = new AbortController();
    const generation = rerouteGenerationRef.current + 1;
    rerouteGenerationRef.current = generation;
    rerouteAbortRef.current = controller;
    setIsRerouting(true);
    setError(null);
    try {
      const path = simulatorEnabledRef.current ? simulatorPathRef.current : null;
      const forwardVia = path && deviatingRef.current
        ? positionAlongRoute(path, simulatorDistanceRef.current + 110)
        : null;
      const remainingStops = remainingWaypointsRef.current;
      const nextRoute = await computeRoute({
        origin: current,
        destination: target,
        waypoints: remainingStops,
        ...(forwardVia ? { forwardVia } : {}),
      }, controller.signal);
      if (!activeRef.current || controller.signal.aborted || generation !== rerouteGenerationRef.current) return;
      if (remainingStops !== remainingWaypointsRef.current) {
        lastRerouteRef.current = -REROUTE_COOLDOWN_MS;
        return;
      }
      if (path) {
        const latest = previousPositionRef.current;
        const offset = latest && forwardMatch(nextRoute, latest);
        if (offset === null || !latest || (forwardVia && forwardMatch(nextRoute, forwardVia) === null)) {
          throw new Error("No connected forward route was found.");
        }
        simulatorDistanceRef.current = offset;
      }
      deviatingRef.current = false;
      routeStopCountRef.current = remainingStops.length;
      routeRef.current = nextRoute;
      simulatorPathRef.current = nextRoute;
      previousProgressRef.current = path ? simulatorDistanceRef.current : undefined;
      progressRouteRef.current = nextRoute;
      onRouteChangeRef.current(nextRoute);
      setRemainingRoute(nextRoute);
      setStatusMessage("Route updated");
      offRouteSamplesRef.current = 0;
    } catch (requestError) {
      if (controller.signal.aborted || generation !== rerouteGenerationRef.current) return;
      setError(
        requestError instanceof Error && requestError.message
          ? requestError.message
          : "We couldn't update the route. Navigation remains active.",
      );
      setStatusMessage("Rerouting failed. Continuing with the current route.");
    } finally {
      if (rerouteAbortRef.current === controller) {
        rerouteAbortRef.current = null;
        setIsRerouting(false);
      }
    }
  }, []);

  const acceptPosition = useCallback((rawPosition: OriginPosition, sampleOffRoute = true) => {
    const activeRoute = routeRef.current;
    if (!activeRef.current || !activeRoute) return;
    if (!isValidOriginPosition(rawPosition)) {
      setError("The browser returned an invalid location. Navigation is still active.");
      return;
    }
    const previous = previousPositionRef.current;
    const moved = previous ? distanceMeters(previous, rawPosition) : 0;
    const nextPosition =
      rawPosition.headingDegrees === undefined && previous && moved > 2
        ? {
            ...rawPosition,
            headingDegrees: bearingDegrees(
              [previous.longitude, previous.latitude],
              [rawPosition.longitude, rawPosition.latitude],
            ),
          }
        : rawPosition.headingDegrees === undefined && previous?.headingDegrees !== undefined
          ? { ...rawPosition, headingDegrees: previous.headingDegrees }
          : rawPosition;
    previousPositionRef.current = nextPosition;
    setPosition(nextPosition);

    const arrivalThreshold = Math.max(
      ARRIVAL_METERS,
      Math.min(nextPosition.accuracyMeters ?? 0, 100),
    );
    if (progressRouteRef.current !== activeRoute) {
      progressRouteRef.current = activeRoute;
      previousProgressRef.current = undefined;
    }
    const nextProgress = getNavigationProgress(
      activeRoute,
      nextPosition,
      simulatorEnabledRef.current && !deviatingRef.current
        ? simulatorDistanceRef.current
        : previousProgressRef.current,
    );

    const onRoute =
      nextProgress.distanceFromRouteMeters <=
      Math.max(OFF_ROUTE_METERS, nextPosition.accuracyMeters ?? 0);

    // Leg counts are cumulative for this route, including already visited stops.
    const completedStops = routeStopCountRef.current - remainingWaypointsRef.current.length;
    let progressedWaypoints = onRoute && !deviatingRef.current
      ? Math.max(0, nextProgress.visitedWaypointCount - completedStops)
      : 0;
    while (remainingWaypointsRef.current.length) {
      const nextWaypoint = remainingWaypointsRef.current[0]!;
      const waypointIndex = waypointsRef.current.indexOf(nextWaypoint);
      const reachedByDistance =
        distanceMeters(nextPosition, nextWaypoint) <= arrivalThreshold;
      const reachedByProgress = progressedWaypoints > 0;
      if (!reachedByDistance && !reachedByProgress) break;
      if (progressedWaypoints > 0) progressedWaypoints -= 1;

      remainingWaypointsRef.current = remainingWaypointsRef.current.slice(1);
      setStatusMessage(`Stop reached: ${nextWaypoint.label}`);
      void onStopReachedRef.current?.(
        nextWaypoint,
        waypointIndex >= 0 ? waypointIndex : 0,
      );
    }

    const finalDestination = destinationRef.current;
    const routeEnd = routeEndpoint(activeRoute);
    const reachedRouteEnd =
      !deviatingRef.current && onRoute &&
      nextProgress.fractionTravelled >= 0.98 &&
      routeEnd !== null &&
      distanceMeters(nextPosition, routeEnd) <= arrivalThreshold;
    if (
      !remainingWaypointsRef.current.length &&
      finalDestination &&
      (distanceMeters(nextPosition, finalDestination) <= arrivalThreshold ||
        reachedRouteEnd)
    ) {
      const finalProgress = nextProgress;
      setProgress({ ...finalProgress, remainingDistanceMeters: 0, remainingDurationSeconds: 0 });
      setRemainingRoute({
        ...activeRoute,
        geometry: { type: "MultiLineString", coordinates: [] },
        distanceMeters: 0,
        durationSeconds: 0,
      });
      finish();
      return;
    }

    // Show progress on the shared approach. Freeze it once the branch
    // separates so a nearby parallel road cannot advance the original trip.
    if (!deviatingRef.current || (
      nextProgress.distanceFromRouteMeters <= 2 &&
      nextProgress.geometryProgressMeters >= (previousProgressRef.current ?? 0)
    )) {
      previousProgressRef.current = nextProgress.geometryProgressMeters;
      setProgress(nextProgress);
      setRemainingRoute({
        ...activeRoute,
        geometry: nextProgress.remainingGeometry,
        distanceMeters: nextProgress.remainingDistanceMeters,
        durationSeconds: nextProgress.remainingDurationSeconds,
      });
    }
    if (!sampleOffRoute) return;
    if (!onRoute) {
      offRouteSamplesRef.current += 1;
      if (offRouteSamplesRef.current >= OFF_ROUTE_SAMPLES && !rerouteAbortRef.current) {
        void reroute(nextPosition);
      }
    } else {
      offRouteSamplesRef.current = 0;
    }
  }, [finish, reroute]);

  const triggerWrongTurn = useCallback(async () => {
    if (
      !import.meta.env.DEV || !activeRef.current || !simulatorEnabledRef.current ||
      !previousPositionRef.current || deviatingRef.current || wrongTurnAbortRef.current ||
      rerouteAbortRef.current
    ) return;
    const controller = new AbortController();
    const generation = wrongTurnGenerationRef.current + 1;
    wrongTurnGenerationRef.current = generation;
    wrongTurnAbortRef.current = controller;
    setIsPreparingWrongTurn(true);
    setError(null);
    try {
      const original = routeRef.current!;
      // If the car passed the junction during the first lookup, try once
      // from its new position. Never rewind to catch a missed branch.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const origin = previousPositionRef.current!;
        const travelled = simulatorDistanceRef.current;
        const probes = wrongTurnProbes(original, travelled);
        const results = await Promise.allSettled(probes.map(destination =>
          computeRoute({ origin, destination, waypoints: [] }, controller.signal)));
        if (
          !activeRef.current || controller.signal.aborted ||
          generation !== wrongTurnGenerationRef.current || original !== routeRef.current
        ) return;
        const latest = previousPositionRef.current!;
        for (const result of results) {
          if (result.status !== "fulfilled") continue;
          const offset = forwardMatch(result.value, latest);
          if (offset === null || !usableBranch(original, result.value, offset)) continue;
          simulatorPathRef.current = result.value;
          simulatorDistanceRef.current = offset;
          deviatingRef.current = true;
          lastRerouteRef.current = -REROUTE_COOLDOWN_MS;
          setStatusMessage("Simulating a wrong turn on a routed road");
          return;
        }
        if (simulatorDistanceRef.current - travelled < 15) break;
      }
      throw new Error("No connected alternative road found here. Try again farther along the route.");
    } catch (requestError) {
      if (controller.signal.aborted || generation !== wrongTurnGenerationRef.current) return;
      setError(
        requestError instanceof Error && requestError.message
          ? requestError.message
          : "The simulated wrong turn couldn't be prepared.",
      );
    } finally {
      if (wrongTurnAbortRef.current === controller) {
        wrongTurnAbortRef.current = null;
        setIsPreparingWrongTurn(false);
      }
    }
  }, []);

  const start = useCallback(async () => {
    if (!routeRef.current || !destinationRef.current || activeRef.current) return;
    setError(null);
    setStatusMessage(null);
    setIsArrived(false);
    setProgress(null);
    setPosition(null);
    setRemainingRoute(routeRef.current);
    activeRef.current = true;
    remainingWaypointsRef.current = waypointsRef.current;
    routeStopCountRef.current = remainingWaypointsRef.current.length;
    lastRerouteRef.current = -REROUTE_COOLDOWN_MS;
    previousPositionRef.current = null;
    progressRouteRef.current = null;
    previousProgressRef.current = undefined;
    setIsActive(true);
    const startRequest = onStartRef.current?.();
    if (startRequest) {
      await startRequest;
      if (!activeRef.current) return;
    }

    if (import.meta.env.DEV && useSimulator) {
      simulatorEnabledRef.current = true;
      simulatorPathRef.current = routeRef.current;
      simulatorDistanceRef.current = 0;
      const first = simulatedPosition(routeRef.current, 0);
      if (first) acceptPosition(first);
      let elapsedSinceSample = 0;
      simulatorTimerRef.current = window.setInterval(() => {
        const simulatorPath = simulatorPathRef.current;
        if (!simulatorPath || !activeRef.current) return;
        const length = routeGeometryLength(simulatorPath);
        const step = (simulatorSpeedRef.current / 3.6) * (SIMULATOR_TICK_MS / 1_000);
        simulatorDistanceRef.current = Math.min(length, simulatorDistanceRef.current + step);
        if (deviatingRef.current && simulatorDistanceRef.current === length) {
          setError("The alternative road ended. Waiting for a connected route.");
          return;
        }
        // Keep the same one-second cadence for the sustained off-route check.
        elapsedSinceSample += SIMULATOR_TICK_MS;
        const sample = elapsedSinceSample >= 1_000;
        if (sample) elapsedSinceSample = 0;
        const simulated = simulatedPosition(
          simulatorPath,
          simulatorDistanceRef.current,
          previousPositionRef.current?.headingDegrees,
        );
        if (simulated) acceptPosition(simulated, sample);
      }, SIMULATOR_TICK_MS);
      return;
    }

    simulatorEnabledRef.current = false;
    if (!navigator.geolocation) {
      setError("Live location isn't available in this browser.");
      stop();
      return;
    }
    watchIdRef.current = navigator.geolocation.watchPosition(
      (result) =>
        acceptPosition({
          latitude: result.coords.latitude,
          longitude: result.coords.longitude,
          accuracyMeters: result.coords.accuracy,
          ...(result.coords.heading === null || !Number.isFinite(result.coords.heading)
            ? {}
            : { headingDegrees: result.coords.heading }),
        }),
      (geolocationError) => {
        setError(getGeolocationErrorMessage(geolocationError.code));
        if (geolocationError.code === geolocationError.PERMISSION_DENIED) stop();
      },
      { enableHighAccuracy: true, maximumAge: 2_000, timeout: 10_000 },
    );
  }, [acceptPosition, stop, useSimulator]);

  useEffect(
    () => () => {
      activeRef.current = false;
      stopResources();
    },
    [stopResources],
  );

  return {
    error,
    isActive,
    isArrived,
    isPreparingWrongTurn,
    isRerouting,
    position,
    progress,
    remainingRoute,
    setSimulatorSpeedKph,
    setUseSimulator,
    simulatorSpeedKph,
    start,
    statusMessage,
    stop,
    triggerWrongTurn,
    useSimulator,
  };
}
