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
  createWrongTurnTarget,
  distanceMeters,
  getNavigationProgress,
  positionAlongRoute,
  routeEndpoint,
  type NavigationProgress,
} from "./navigation";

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
  const simulatorEnabledRef = useRef(false);
  const routeRef = useRef(route);
  const destinationRef = useRef(destination);
  const waypointsRef = useRef(waypoints);
  const remainingWaypointsRef = useRef(waypoints);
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
      const nextRoute = await computeRoute(
        {
          origin: current,
          destination: target,
          waypoints: remainingWaypointsRef.current,
        },
        controller.signal,
      );
      if (!activeRef.current || controller.signal.aborted || generation !== rerouteGenerationRef.current) return;
      routeRef.current = nextRoute;
      simulatorPathRef.current = nextRoute;
      simulatorDistanceRef.current = 0;
      previousPositionRef.current = null;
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

  const acceptPosition = useCallback((rawPosition: OriginPosition) => {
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
      previousProgressRef.current,
    );
    previousProgressRef.current = nextProgress.geometryProgressMeters;
    const onRoute =
      nextProgress.distanceFromRouteMeters <=
      Math.max(OFF_ROUTE_METERS, nextPosition.accuracyMeters ?? 0);
    const completedWaypointCount = Math.min(
      nextProgress.visitedWaypointCount,
      waypointsRef.current.length,
    );

    let progressedWaypoints = onRoute ? completedWaypointCount : 0;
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
      onRoute &&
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

    setProgress(nextProgress);
    setRemainingRoute({
      ...activeRoute,
      geometry: nextProgress.remainingGeometry,
      distanceMeters: nextProgress.remainingDistanceMeters,
      durationSeconds: nextProgress.remainingDurationSeconds,
    });
    const threshold = Math.max(OFF_ROUTE_METERS, nextPosition.accuracyMeters ?? 0);
    if (nextProgress.distanceFromRouteMeters > threshold) {
      offRouteSamplesRef.current += 1;
      if (offRouteSamplesRef.current >= OFF_ROUTE_SAMPLES) void reroute(nextPosition);
    } else {
      offRouteSamplesRef.current = 0;
    }
  }, [finish, reroute]);

  const triggerWrongTurn = useCallback(async () => {
    const current = position;
    if (!import.meta.env.DEV || !activeRef.current || !simulatorEnabledRef.current || !current || isPreparingWrongTurn) return;
    wrongTurnAbortRef.current?.abort();
    const controller = new AbortController();
    const generation = wrongTurnGenerationRef.current + 1;
    wrongTurnGenerationRef.current = generation;
    wrongTurnAbortRef.current = controller;
    setIsPreparingWrongTurn(true);
    setError(null);
    try {
      const detour = await computeRoute(
        { origin: current, destination: createWrongTurnTarget(current), waypoints: [] },
        controller.signal,
      );
      if (!activeRef.current || controller.signal.aborted || generation !== wrongTurnGenerationRef.current) return;
      simulatorPathRef.current = detour;
      simulatorDistanceRef.current = 0;
      setStatusMessage("Simulating a wrong turn on a routed road");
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
  }, [isPreparingWrongTurn, position]);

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
      const first = positionAlongRoute(routeRef.current, 0);
      if (first) acceptPosition(first);
      simulatorTimerRef.current = window.setInterval(() => {
        const simulatorPath = simulatorPathRef.current;
        if (!simulatorPath || !activeRef.current) return;
        simulatorDistanceRef.current += simulatorSpeedRef.current / 3.6;
        const simulated = positionAlongRoute(simulatorPath, simulatorDistanceRef.current);
        if (simulated) acceptPosition(simulated);
      }, 1_000);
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
