import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import type { ComputedRoute } from "@gosmart/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveNavigationPanel } from "../features/navigation/LiveNavigationPanel";
import { forwardMatch, getNavigationProgress, simulatedPosition, usableBranch } from "../features/navigation/navigation";
import { useLiveNavigation } from "../features/navigation/useLiveNavigation";

const route: ComputedRoute = {
  geometry: {
    type: "MultiLineString",
    coordinates: [[[-52.75, 47.55], [-52.74, 47.55], [-52.73, 47.55]]],
  },
  distanceMeters: 2_000,
  durationSeconds: 600,
  legs: [
    {
      distanceMeters: 1_000,
      durationSeconds: 300,
      instructions: [{ text: "Continue east", distanceMeters: 1_000, durationSeconds: 300 }],
    },
    {
      distanceMeters: 1_000,
      durationSeconds: 300,
      instructions: [{ text: "Turn right", distanceMeters: 1_000, durationSeconds: 300 }],
    },
  ],
};

const waypoint = {
  id: "waypoint",
  label: "Intermediate stop",
  latitude: 47.55,
  longitude: -52.74,
  resultType: "amenity",
};
const destination = {
  id: "destination",
  label: "Destination",
  latitude: 47.55,
  longitude: -52.73,
  resultType: "amenity",
};

function Harness({ onArrival = vi.fn() }: { onArrival?: () => void } = {}) {
  const [activeRoute, setActiveRoute] = useState(route);
  const navigation = useLiveNavigation({
    route: activeRoute,
    destination,
    waypoints: [waypoint],
    onDestinationReached: onArrival,
    onRouteChange: setActiveRoute,
  });
  return (
    <>
      <LiveNavigationPanel navigation={navigation} />
      <output data-testid="navigation-state">
        {JSON.stringify({
          position: navigation.position,
          remainingStart:
            navigation.remainingRoute?.geometry.coordinates[0]?.[0],
        })}
      </output>
    </>
  );
}

function installGeolocation() {
  let success: PositionCallback = () => undefined;
  let failure: PositionErrorCallback = () => undefined;
  const clearWatch = vi.fn();
  const watchPosition = vi.fn<Geolocation["watchPosition"]>((next, error) => {
    success = next;
    failure = error ?? (() => undefined);
    return 42;
  });
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: { clearWatch, getCurrentPosition: vi.fn(), watchPosition },
  });
  return { clearWatch, emit: (latitude: number, longitude: number) => success({ coords: { accuracy: 5, altitude: null, altitudeAccuracy: null, heading: null, latitude, longitude, speed: null, toJSON: () => ({}) }, timestamp: Date.now(), toJSON: () => ({}) }), fail: (code: number) => failure({ code, message: "private detail", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "geolocation");
});

describe("live navigation", () => {
  it("projects location onto the route and derives remaining guidance", () => {
    const progress = getNavigationProgress(route, { latitude: 47.55, longitude: -52.735 });
    expect(progress.remainingDistanceMeters).toBeGreaterThan(400);
    expect(progress.remainingDistanceMeters).toBeLessThan(600);
    expect(progress.remainingDurationSeconds).toBeGreaterThan(100);
    expect(progress.upcomingInstruction?.text).toBe("Turn right");
    expect(progress.visitedWaypointCount).toBe(1);
    expect(progress.remainingGeometry.coordinates[0]?.[0]?.[0]).toBeCloseTo(-52.735, 4);
  });

  it("keeps remaining progress moving forward where the route retraces the same road", () => {
    const retraced: ComputedRoute = {
      ...route,
      geometry: {
        type: "MultiLineString",
        coordinates: [
          [[-52.75, 47.55], [-52.74, 47.55]],
          [[-52.74, 47.55], [-52.75, 47.55], [-52.75, 47.54]],
        ],
      },
    };
    const inbound = getNavigationProgress(retraced, { latitude: 47.55, longitude: -52.742 });
    const outbound = getNavigationProgress(
      retraced,
      { latitude: 47.55, longitude: -52.746 },
      inbound.geometryProgressMeters,
    );
    const later = getNavigationProgress(
      retraced,
      { latitude: 47.548, longitude: -52.75 },
      outbound.geometryProgressMeters,
    );

    expect(outbound.geometryProgressMeters).toBeGreaterThan(inbound.geometryProgressMeters);
    expect(outbound.remainingDistanceMeters).toBeLessThan(inbound.remainingDistanceMeters);
    expect(later.remainingDistanceMeters).toBeLessThan(outbound.remainingDistanceMeters);
    expect(outbound.remainingGeometry.coordinates.flat()[0]?.[0]).toBeCloseTo(-52.746, 4);
  });

  it("starts and ends continuous GPS tracking while updating guidance", async () => {
    const geolocation = installGeolocation();
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    expect(navigator.geolocation.watchPosition).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
      expect.objectContaining({ enableHighAccuracy: true }),
    );
    act(() => {
      geolocation.emit(47.55, -52.75);
      geolocation.emit(47.55, -52.745);
    });
    expect(await screen.findByText("Continue east")).toBeVisible();
    expect(screen.getByText("1.5 km")).toBeVisible();
    expect(screen.getByTestId("navigation-state")).toHaveTextContent("headingDegrees");
    expect(screen.getByTestId("navigation-state")).toHaveTextContent("-52.745");
    fireEvent.click(screen.getByRole("button", { name: "End navigation" }));
    expect(geolocation.clearWatch).toHaveBeenCalledWith(42);
    expect(screen.getByRole("button", { name: "Start navigation" })).toBeVisible();
  });

  it("reroutes after sustained off-route samples and omits visited waypoints", async () => {
    const geolocation = installGeolocation();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ route }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    act(() => {
      geolocation.emit(47.55, -52.74);
      geolocation.emit(47.5515, -52.735);
      geolocation.emit(47.5515, -52.735);
      geolocation.emit(47.5515, -52.735);
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const request = fetchMock.mock.calls[0]?.[1];
    expect(JSON.parse(String(request?.body))).toMatchObject({ waypoints: [] });
  });

  it("clears tracking and aborts an in-flight reroute when unmounted", async () => {
    const geolocation = installGeolocation();
    const fetchMock = vi.fn<typeof fetch>(() => new Promise(() => undefined));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    act(() => {
      geolocation.emit(47.5515, -52.735);
      geolocation.emit(47.5515, -52.735);
      geolocation.emit(47.5515, -52.735);
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const signal = fetchMock.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    view.unmount();
    expect(geolocation.clearWatch).toHaveBeenCalledWith(42);
    expect(signal?.aborted).toBe(true);
  });

  it("keeps navigation active with a safe message when rerouting fails", async () => {
    const geolocation = installGeolocation();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ error: "Route calculation is temporarily unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    act(() => {
      geolocation.emit(47.5515, -52.735);
      geolocation.emit(47.5515, -52.735);
      geolocation.emit(47.5515, -52.735);
    });
    expect(await screen.findByText("Rerouting failed. Continuing with the current route.")).toBeVisible();
    expect(screen.getByRole("button", { name: "End navigation" })).toBeVisible();
  });

  it("smooths a sharp turn without moving the vehicle off the road", () => {
    const corner: ComputedRoute = {
      ...route,
      geometry: { type: "MultiLineString", coordinates: [[[-52.75, 47.55], [-52.75, 47.56]]] },
    };
    const position = simulatedPosition(corner, 100, 90)!;
    expect(position.longitude).toBe(-52.75);
    expect(position.headingDegrees).toBe(45);
    expect(simulatedPosition(corner, 110, position.headingDegrees)?.headingDegrees).toBe(0);
  });

  it("rejects disconnected roads and a route that immediately doubles back", () => {
    const start = { longitude: -52.75, latitude: 47.55, headingDegrees: 90 };
    const reversed: ComputedRoute = {
      ...route,
      geometry: { type: "MultiLineString", coordinates: [[[-52.75, 47.55], [-52.76, 47.55]]] },
    };
    expect(forwardMatch(reversed, start)).toBeNull();
    const disconnected: ComputedRoute = {
      ...route,
      geometry: {
        type: "MultiLineString",
        coordinates: [
          [[-52.75, 47.55], [-52.749, 47.55]],
          [[-52.749, 47.551], [-52.749, 47.556]],
        ],
      },
    };
    expect(usableBranch(route, disconnected, 0)).toBe(false);
  });

  it("drives through the wrong turn, keeps moving during rerouting and visits the remaining stop", async () => {
    vi.useFakeTimers();
    const onArrival = vi.fn();
    const branch: ComputedRoute = {
      ...route,
      geometry: {
        type: "MultiLineString",
        coordinates: [[[-52.75, 47.55], [-52.749, 47.55], [-52.749, 47.556]]],
      },
    };
    let resolveRoute!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { resolveRoute = resolve; });
    const fetchMock = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => Response.json({ route: branch }))
      .mockImplementationOnce(async () => Response.json({ route }))
      .mockImplementationOnce(async () => Response.json({ route }))
      .mockReturnValue(pending);
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness onArrival={onArrival} />);
    const position = () => JSON.parse(screen.getByTestId("navigation-state").textContent!).position;
    fireEvent.click(screen.getByLabelText("Development driving simulator"));
    fireEvent.change(screen.getByLabelText("Simulator speed"), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    await act(async () => vi.advanceTimersByTimeAsync(1_100));
    fireEvent.click(screen.getByRole("button", { name: "Simulate wrong turn" }));
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(position().longitude).toBeCloseTo(-52.749, 5);
    expect(position().latitude).toBeGreaterThan(47.55);
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const request = JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body));
    expect(request.origin.latitude).toBeCloseTo(position().latitude, 6);
    expect(request.forwardVia.latitude).toBeGreaterThan(request.origin.latitude);
    expect(request.waypoints).toEqual([{ latitude: 47.55, longitude: -52.74 }]);
    expect(request.destination.longitude).toEqual(destination.longitude);
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    const before = position();
    expect(before.latitude).toBeGreaterThan(request.origin.latitude);
    const rerouted: ComputedRoute = {
      ...route,
      geometry: {
        type: "MultiLineString",
        coordinates: [
          [[-52.749, request.origin.latitude], [-52.749, request.forwardVia.latitude]],
          [[-52.749, request.forwardVia.latitude], [-52.749, 47.5538], [-52.74, 47.5538],
            [-52.74, 47.55], [-52.73, 47.55]],
        ],
      },
      distanceMeters: 2_100,
      legs: [{ ...route.legs[0]!, distanceMeters: 1_350 }, { ...route.legs[1]!, distanceMeters: 750 }],
    };
    await act(async () => resolveRoute(Response.json({ route: rerouted })));
    expect(screen.getByText("Route updated")).toBeVisible();
    expect(position()).toEqual(before);
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(position().latitude).toBeGreaterThan(before.latitude);
    await act(async () => vi.advanceTimersByTimeAsync(40_000));
    expect(screen.getByText("Stop reached: Intermediate stop")).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.getByText("Destination reached")).toBeVisible();
    expect(onArrival).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("detects ordered stops and finishes when the destination is reached", () => {
    const onArrival = vi.fn();
    const geolocation = installGeolocation();
    render(<Harness onArrival={onArrival} />);
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    act(() => geolocation.emit(waypoint.latitude, waypoint.longitude));
    expect(screen.getByText(`Stop reached: ${waypoint.label}`)).toBeVisible();
    act(() => geolocation.emit(destination.latitude, destination.longitude));
    expect(screen.getByText("Destination reached")).toBeVisible();
    expect(screen.queryByRole("button", { name: "End navigation" })).not.toBeInTheDocument();
    expect(geolocation.clearWatch).toHaveBeenCalledWith(42);
    expect(onArrival).toHaveBeenCalledOnce();
  });

  it("detects a snapped intermediate stop and arrival at the end of the routed road", () => {
    const onArrival = vi.fn();
    const onStop = vi.fn();
    const geolocation = installGeolocation();
    const snappedRoute: ComputedRoute = {
      ...route,
      geometry: {
        type: "MultiLineString",
        coordinates: [[[-52.75, 47.55], [-52.74, 47.55], [-52.73, 47.5506]]],
      },
    };
    function SnappedHarness() {
      const navigation = useLiveNavigation({
        route: snappedRoute,
        destination: { ...destination, latitude: 47.55 },
        waypoints: [{ ...waypoint, latitude: 47.5506 }],
        onDestinationReached: onArrival,
        onStopReached: onStop,
        onRouteChange: vi.fn(),
      });
      return <LiveNavigationPanel navigation={navigation} />;
    }
    render(<SnappedHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    act(() => geolocation.emit(47.55, -52.739));
    expect(screen.getByText(`Stop reached: ${waypoint.label}`)).toBeVisible();
    expect(onStop).toHaveBeenCalledWith(expect.objectContaining({ id: "waypoint" }), 0);

    act(() => geolocation.emit(47.5506, -52.73));
    expect(screen.getByText("Destination reached")).toBeVisible();
    expect(onArrival).toHaveBeenCalledOnce();
  });

  it("stops safely when location permission is denied", () => {
    const geolocation = installGeolocation();
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    act(() => geolocation.fail(1));
    expect(screen.getByRole("alert")).toHaveTextContent("Location permission was denied");
    expect(geolocation.clearWatch).toHaveBeenCalledWith(42);
  });
});
