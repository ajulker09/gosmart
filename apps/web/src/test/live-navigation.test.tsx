import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import type { ComputedRoute } from "@gosmart/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveNavigationPanel } from "../features/navigation/LiveNavigationPanel";
import { getNavigationProgress } from "../features/navigation/navigation";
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

  it("runs the development simulator and can simulate a wrong-turn reroute", async () => {
    vi.useFakeTimers();
    const detourRoute: ComputedRoute = {
      ...route,
      geometry: {
        type: "MultiLineString",
        coordinates: [[[-52.75, 47.55], [-52.75, 47.556]]],
      },
      distanceMeters: 700,
      durationSeconds: 120,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ route: detourRoute }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValue(
        new Response(JSON.stringify({ route }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness />);
    fireEvent.click(screen.getByLabelText("Development driving simulator"));
    fireEvent.change(screen.getByLabelText("Simulator speed"), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    await act(async () => vi.advanceTimersByTimeAsync(1_100));
    fireEvent.click(screen.getByRole("button", { name: "Simulate wrong turn" }));
    await act(async () => Promise.resolve());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(4_100));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Route updated")).toBeVisible();
    expect(screen.getByRole("button", { name: "End navigation" })).toBeVisible();
  });

  it("continues simulated movement along the recalculated route after rerouting", async () => {
    vi.useFakeTimers();
    const detourRoute: ComputedRoute = {
      ...route,
      geometry: {
        type: "MultiLineString",
        coordinates: [[[-52.75, 47.55], [-52.75, 47.556]]],
      },
      distanceMeters: 700,
      durationSeconds: 120,
    };
    const recalculatedRoute: ComputedRoute = {
      ...route,
      geometry: {
        type: "MultiLineString",
        coordinates: [[[-52.75, 47.556], [-52.73, 47.556], [-52.73, 47.55]]],
      },
      distanceMeters: 2_200,
      durationSeconds: 400,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ route: detourRoute }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValue(
        new Response(JSON.stringify({ route: recalculatedRoute }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness />);
    fireEvent.click(screen.getByLabelText("Development driving simulator"));
    fireEvent.change(screen.getByLabelText("Simulator speed"), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    await act(async () => vi.advanceTimersByTimeAsync(1_100));
    fireEvent.click(screen.getByRole("button", { name: "Simulate wrong turn" }));
    await act(async () => Promise.resolve());

    const detourRequest = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(detourRequest.destination.latitude).not.toBeCloseTo(47.55, 3);

    await act(async () => vi.advanceTimersByTimeAsync(4_100));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Route updated")).toBeVisible();

    const readPosition = () =>
      JSON.parse(screen.getByTestId("navigation-state").textContent ?? "{}").position as {
        latitude: number;
        longitude: number;
        headingDegrees?: number;
      };
    const before = readPosition();
    await act(async () => vi.advanceTimersByTimeAsync(2_100));
    const after = readPosition();

    expect(after.latitude).toBeCloseTo(47.556, 4);
    expect(after.longitude).toBeGreaterThan(before.longitude);
    expect(after.longitude).toBeLessThan(-52.73);
    expect(after.headingDegrees).toBeCloseTo(90, 0);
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
