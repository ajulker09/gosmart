import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MapView } from "../components/map/MapView";
import type { OriginFeatureCollection } from "../components/map/geolocation";
import {
  FullscreenControl,
  GeoJSONSource,
  Map,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
} from "./maplibre.mock";

const originalGeolocationDescriptor = Object.getOwnPropertyDescriptor(
  window.navigator,
  "geolocation",
);

interface MapOptions {
  attributionControl: { compact: boolean };
  center: [number, number];
  container: HTMLElement;
  interactive: boolean;
  style: string;
  zoom: number;
}

afterEach(() => {
  Map.reset();
  if (originalGeolocationDescriptor) {
    Object.defineProperty(
      window.navigator,
      "geolocation",
      originalGeolocationDescriptor,
    );
  } else {
    Reflect.deleteProperty(window.navigator, "geolocation");
  }
});

function installGeolocation(
  implementation: Geolocation["getCurrentPosition"],
) {
  const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>();
  const watchPosition = vi.fn<Geolocation["watchPosition"]>();
  getCurrentPosition.mockImplementation(implementation);
  const geolocation: Geolocation = {
    clearWatch: vi.fn(),
    getCurrentPosition,
    watchPosition,
  };

  Object.defineProperty(window.navigator, "geolocation", {
    configurable: true,
    value: geolocation,
  });

  return { getCurrentPosition, watchPosition };
}

function createPosition(
  longitude = -52.7126,
  latitude = 47.5615,
  accuracy = 24,
): GeolocationPosition {
  return {
    coords: {
      accuracy,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      latitude,
      longitude,
      speed: null,
      toJSON: () => ({}),
    },
    timestamp: 1_797_811_200_000,
    toJSON: () => ({}),
  };
}

function createPositionError(code: number): GeolocationPositionError {
  return {
    code,
    message: "sensitive browser detail",
    PERMISSION_DENIED: 1,
    POSITION_UNAVAILABLE: 2,
    TIMEOUT: 3,
  };
}

describe("MapView", () => {
  it("registers Vite's emitted MapLibre worker asset", () => {
    expect(setWorkerUrl).toHaveBeenCalledWith(
      "/assets/maplibre-worker.test.js",
    );
  });

  it("initializes a Geoapify OSM Bright map centered on St. John's", () => {
    render(<MapView apiKey="test key" />);

    const map = Map.instances[0];
    expect(map).toBeDefined();

    const options = map?.options as MapOptions;
    expect(options).toMatchObject({
      attributionControl: { compact: true },
      center: [-52.7126, 47.5615],
      interactive: true,
      style:
        "https://maps.geoapify.com/v1/styles/osm-bright/style.json?apiKey=test%20key",
      zoom: 12,
    });
    expect(options.container).toBeInstanceOf(HTMLElement);
    expect(options.container).toHaveClass("h-full", "w-full");
    expect(options.container.parentElement).toHaveClass("absolute", "inset-0");
    expect(map?.addControl).toHaveBeenCalledWith(
      expect.any(NavigationControl),
      "top-right",
    );
    expect(map?.addControl).toHaveBeenCalledWith(
      expect.any(FullscreenControl),
      "top-right",
    );
    expect(map?.addControl).toHaveBeenCalledWith(
      expect.any(ScaleControl),
      "bottom-left",
    );
  });

  it("shows loading until MapLibre reports that the map is ready", () => {
    render(<MapView apiKey="test-key" />);

    expect(screen.getByRole("status")).toHaveTextContent("Loading map");

    act(() => Map.instances[0]?.emit("load"));

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(Map.instances[0]?.resize).toHaveBeenCalledOnce();
  });

  it("uses a one-shot GPS position and renders its marker and accuracy circle", async () => {
    const { getCurrentPosition, watchPosition } = installGeolocation(
      (success) => success(createPosition()),
    );
    const user = userEvent.setup();
    render(<MapView apiKey="test-key" />);
    const map = Map.instances[0];
    act(() => map?.emit("load"));

    await user.click(screen.getByRole("button", { name: "My location" }));

    expect(getCurrentPosition).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
      { enableHighAccuracy: true, maximumAge: 60_000, timeout: 10_000 },
    );
    expect(watchPosition).not.toHaveBeenCalled();

    const source = map?.getSource("gosmart-origin") as GeoJSONSource;
    const data = source.data as OriginFeatureCollection;
    expect(data.features).toHaveLength(2);
    expect(data.features.map((feature) => feature.geometry.type)).toEqual([
      "Polygon",
      "Point",
    ]);
    expect(map?.addLayer).toHaveBeenCalledTimes(4);
    expect(map?.easeTo).toHaveBeenCalledWith({
      center: [-52.7126, 47.5615],
      duration: 800,
      zoom: 15,
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Using your current location as the origin",
    );
  });

  it("displays searched origin and destination markers", () => {
    render(
      <MapView
        apiKey="test-key"
        origin={{
          id: "origin",
          label: "Memorial University",
          latitude: 47.5724,
          longitude: -52.7322,
          resultType: "amenity",
        }}
        destination={{
          id: "destination",
          label: "Avalon Mall",
          latitude: 47.5618,
          longitude: -52.7544,
          resultType: "amenity",
        }}
      />,
    );
    const map = Map.instances[0];
    act(() => map?.emit("load"));

    const origin = map?.getSource("gosmart-origin") as GeoJSONSource;
    const destination = map?.getSource("gosmart-destination") as GeoJSONSource;
    expect(origin.data).toMatchObject({
      features: [
        {
          geometry: { coordinates: [-52.7322, 47.5724], type: "Point" },
        },
      ],
    });
    expect(destination.data).toMatchObject({
      features: [
        {
          geometry: { coordinates: [-52.7544, 47.5618], type: "Point" },
        },
      ],
    });
    expect(map?.addLayer).toHaveBeenCalledTimes(5);
    expect(map?.fitBounds).toHaveBeenCalledWith(
      [
        [-52.7544, 47.5618],
        [-52.7322, 47.5724],
      ],
      { duration: 800, maxZoom: 15, padding: 80 },
    );
  });

  it("renders a route line, waypoint marker, and fits the complete geometry", () => {
    const route = {
      geometry: {
        type: "MultiLineString" as const,
        coordinates: [
          [
            [-52.7322, 47.5724],
            [-52.74, 47.568],
          ],
          [
            [-52.74, 47.568],
            [-52.7544, 47.5618],
          ],
        ],
      },
      distanceMeters: 4200,
      durationSeconds: 620,
      legs: [],
    };
    render(
      <MapView
        apiKey="test-key"
        waypoints={[
          {
            id: "stop",
            label: "Intermediate stop",
            latitude: 47.568,
            longitude: -52.74,
            resultType: "amenity",
          },
        ]}
        route={route}
      />,
    );
    const map = Map.instances[0];
    act(() => map?.emit("load"));

    expect((map?.getSource("gosmart-route") as GeoJSONSource).data).toEqual({
      type: "Feature",
      properties: {},
      geometry: route.geometry,
    });
    expect((map?.getSource("gosmart-waypoints") as GeoJSONSource).data).toMatchObject({
      features: [
        { geometry: { type: "Point", coordinates: [-52.74, 47.568] } },
      ],
    });
    expect(map?.fitBounds).toHaveBeenCalledWith(
      [
        [-52.7544, 47.5618],
        [-52.7322, 47.5724],
      ],
      { duration: 800, maxZoom: 15, padding: 80 },
    );
  });

  it.each([
    [1, "Location permission was denied"],
    [2, "Your location is currently unavailable"],
    [3, "Finding your location took too long"],
  ])(
    "handles geolocation error code %s safely",
    async (code, expectedMessage) => {
      installGeolocation((_success, error) =>
        error?.(createPositionError(code)),
      );
      const user = userEvent.setup();
      render(<MapView apiKey="test-key" />);
      act(() => Map.instances[0]?.emit("load"));

      await user.click(screen.getByRole("button", { name: "My location" }));

      expect(screen.getByRole("alert")).toHaveTextContent(expectedMessage);
      expect(screen.getByRole("alert")).not.toHaveTextContent(
        "sensitive browser detail",
      );
      expect(
        screen.getByRole("button", { name: "Choose origin" }),
      ).toBeEnabled();
    },
  );

  it("handles browsers without geolocation support", async () => {
    Object.defineProperty(window.navigator, "geolocation", {
      configurable: true,
      value: undefined,
    });
    const user = userEvent.setup();
    render(<MapView apiKey="test-key" />);
    act(() => Map.instances[0]?.emit("load"));

    await user.click(screen.getByRole("button", { name: "My location" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Location isn't available in this browser",
    );
  });

  it("allows an origin to be selected manually without an accuracy circle", async () => {
    const user = userEvent.setup();
    render(<MapView apiKey="test-key" />);
    const map = Map.instances[0];
    act(() => map?.emit("load"));

    await user.click(screen.getByRole("button", { name: "Choose origin" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Click the map to choose your origin",
    );
    expect(map?.canvas.style.cursor).toBe("crosshair");

    act(() =>
      map?.emit("click", { lngLat: { lat: 47.57, lng: -52.73 } }),
    );

    const source = map?.getSource("gosmart-origin") as GeoJSONSource;
    const data = source.data as OriginFeatureCollection;
    expect(data.features).toHaveLength(1);
    expect(data.features[0]?.geometry).toEqual({
      type: "Point",
      coordinates: [-52.73, 47.57],
    });
    expect(map?.canvas.style.cursor).toBe("");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Origin selected on the map",
    );
  });

  it("explains how to configure a missing API key without creating a map", () => {
    render(<MapView apiKey="  " />);

    expect(screen.getByRole("alert")).toHaveTextContent("Map unavailable");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "VITE_GEOAPIFY_MAP_API_KEY",
    );
    expect(Map.instances).toHaveLength(0);
  });

  it("shows a safe message when MapLibre initialization fails", () => {
    Map.initializationError = new Error("secret provider response");

    render(<MapView apiKey="test-key" />);

    expect(screen.getByRole("alert")).toHaveTextContent("Map couldn't load");
    expect(screen.getByRole("alert")).not.toHaveTextContent(
      "secret provider response",
    );
  });

  it("shows a safe message when the initial map load fails", () => {
    render(<MapView apiKey="test-key" />);

    act(() => Map.instances[0]?.emit("error"));

    expect(screen.getByRole("alert")).toHaveTextContent("Map couldn't load");
  });

  it("rotates the directional arrow according to movement bearing", () => {
    const { rerender } = render(
      <MapView
        apiKey="test-key"
        navigationPosition={{ latitude: 47.56, longitude: -52.72, headingDegrees: 90 }}
        isNavigating
      />,
    );
    const map = Map.instances[0];
    act(() => map?.emit("load"));

    const arrowLayer = map?.addLayer.mock.calls
      .map(([layer]) => layer as { id: string; layout?: Record<string, unknown>; filter?: unknown })
      .find((layer) => layer.id === "gosmart-origin-arrow");
    expect(arrowLayer?.layout).toMatchObject({
      "text-field": "▲",
      "text-rotate": ["get", "bearing"],
      "text-rotation-alignment": "map",
    });
    expect(arrowLayer?.filter).toEqual([
      "all",
      ["==", ["get", "kind"], "origin"],
      ["has", "bearing"],
    ]);

    const source = map?.getSource("gosmart-origin") as GeoJSONSource;
    expect((source.data as OriginFeatureCollection).features.at(-1)?.properties.bearing).toBe(90);

    rerender(
      <MapView
        apiKey="test-key"
        navigationPosition={{ latitude: 47.561, longitude: -52.72, headingDegrees: 0 }}
        isNavigating
      />,
    );
    expect((source.data as OriginFeatureCollection).features.at(-1)?.properties).toMatchObject({
      bearing: 0,
    });
    expect((source.data as OriginFeatureCollection).features.at(-1)?.geometry).toMatchObject({
      coordinates: [-52.72, 47.561],
    });
    expect(map?.easeTo).toHaveBeenLastCalledWith({
      center: [-52.72, 47.561],
      duration: 800,
      zoom: 15,
    });
  });

  it("draws the shrinking remaining route during navigation without refitting the camera", () => {
    const fullRoute = {
      geometry: {
        type: "MultiLineString" as const,
        coordinates: [[[-52.75, 47.55], [-52.74, 47.55], [-52.73, 47.55]]],
      },
      distanceMeters: 1500,
      durationSeconds: 300,
      legs: [],
    };
    const remainingRoute = {
      ...fullRoute,
      geometry: {
        type: "MultiLineString" as const,
        coordinates: [[[-52.74, 47.55], [-52.73, 47.55]]],
      },
    };
    const { rerender } = render(
      <MapView
        apiKey="test-key"
        route={fullRoute}
        navigationPosition={{ latitude: 47.55, longitude: -52.75, headingDegrees: 90 }}
        isNavigating
      />,
    );
    const map = Map.instances[0];
    act(() => map?.emit("load"));
    map?.fitBounds.mockClear();

    rerender(
      <MapView
        apiKey="test-key"
        route={remainingRoute}
        navigationPosition={{ latitude: 47.55, longitude: -52.74, headingDegrees: 90 }}
        isNavigating
      />,
    );

    expect((map?.getSource("gosmart-route") as GeoJSONSource).data).toEqual({
      type: "Feature",
      properties: {},
      geometry: remainingRoute.geometry,
    });
    expect(map?.fitBounds).not.toHaveBeenCalled();
    expect(map?.easeTo).toHaveBeenLastCalledWith({
      center: [-52.74, 47.55],
      duration: 800,
      zoom: 15,
    });
  });

  it("removes the map and its resources when unmounted", () => {
    const { unmount } = render(<MapView apiKey="test-key" />);
    const map = Map.instances[0];

    unmount();

    expect(map?.remove).toHaveBeenCalledOnce();
  });
});
