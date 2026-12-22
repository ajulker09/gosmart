
import { useEffect, useRef, useState } from "react";
import type { ComputedRoute, LocationResult } from "@gosmart/shared";
import {
  FullscreenControl,
  GeoJSONSource,
  Map,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
} from "maplibre-gl";
import mapLibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  createOriginFeatureCollection,
  getGeolocationErrorMessage,
  isValidOriginPosition,
  type OriginPosition,
} from "./geolocation";

const ST_JOHNS_CENTER: [number, number] = [-52.7126, 47.5615];
const DEFAULT_ZOOM = 12;
const ORIGIN_ZOOM = 15;
const ORIGIN_SOURCE_ID = "gosmart-origin";
const ACCURACY_FILL_LAYER_ID = "gosmart-origin-accuracy-fill";
const ACCURACY_OUTLINE_LAYER_ID = "gosmart-origin-accuracy-outline";
const ORIGIN_DOT_LAYER_ID = "gosmart-origin-dot";
const ORIGIN_ARROW_LAYER_ID = "gosmart-origin-arrow";
const DESTINATION_SOURCE_ID = "gosmart-destination";
const DESTINATION_DOT_LAYER_ID = "gosmart-destination-dot";
const WAYPOINT_SOURCE_ID = "gosmart-waypoints";
const WAYPOINT_DOT_LAYER_ID = "gosmart-waypoint-dots";
const ROUTE_SOURCE_ID = "gosmart-route";
const ROUTE_CASING_LAYER_ID = "gosmart-route-casing";
const ROUTE_LINE_LAYER_ID = "gosmart-route-line";

// MapLibre 6 uses a separate ESM worker. Vite must emit that worker as an
// application asset rather than letting MapLibre infer a path inside .vite/deps.
setWorkerUrl(mapLibreWorkerUrl);

type MapStatus = "loading" | "ready" | "error";
type LocationStatus = "idle" | "locating" | "manual" | "selected" | "error";

interface MapViewProps {
  apiKey?: string;
  className?: string;
  origin?: (LocationResult & { accuracyMeters?: number }) | null;
  destination?: LocationResult | null;
  waypoints?: LocationResult[];
  route?: ComputedRoute | null;
  navigationPosition?: OriginPosition | null;
  isNavigating?: boolean;
  onOriginChange?: (
    position: OriginPosition,
    source: "gps" | "manual",
  ) => void;
}

function getMapStyleUrl(apiKey: string) {
  return `https://maps.geoapify.com/v1/styles/osm-bright/style.json?apiKey=${encodeURIComponent(apiKey)}`;
}

function showOrigin(map: Map, position: OriginPosition) {
  const data = createOriginFeatureCollection(position);
  const existingSource = map.getSource(ORIGIN_SOURCE_ID) as
    | GeoJSONSource
    | undefined;

  if (existingSource) {
    void existingSource.setData(data);
  } else {
    map.addSource(ORIGIN_SOURCE_ID, { type: "geojson", data });
    map.addLayer({
      id: ACCURACY_FILL_LAYER_ID,
      type: "fill",
      source: ORIGIN_SOURCE_ID,
      filter: ["==", ["get", "kind"], "accuracy"],
      paint: { "fill-color": "#2563eb", "fill-opacity": 0.14 },
    });
    map.addLayer({
      id: ACCURACY_OUTLINE_LAYER_ID,
      type: "line",
      source: ORIGIN_SOURCE_ID,
      filter: ["==", ["get", "kind"], "accuracy"],
      paint: {
        "line-color": "#2563eb",
        "line-opacity": 0.4,
        "line-width": 1.5,
      },
    });
    map.addLayer({
      id: ORIGIN_DOT_LAYER_ID,
      type: "circle",
      source: ORIGIN_SOURCE_ID,
      filter: ["==", ["get", "kind"], "origin"],
      paint: {
        "circle-color": "#2563eb",
        "circle-radius": 8,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 3,
      },
    });
    map.addLayer({
      id: ORIGIN_ARROW_LAYER_ID,
      type: "symbol",
      source: ORIGIN_SOURCE_ID,
      filter: ["all", ["==", ["get", "kind"], "origin"], ["has", "bearing"]],
      layout: {
        "text-field": "▲",
        "text-size": 13,
        "text-rotate": ["get", "bearing"],
        "text-rotation-alignment": "map",
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: {
        "text-color": "#ffffff",
        "text-halo-color": "#2563eb",
        "text-halo-width": 1,
      },
    });
  }

  map.easeTo({
    center: [position.longitude, position.latitude],
    duration: 800,
    zoom: Math.max(map.getZoom(), ORIGIN_ZOOM),
  });
}

function clearSource(map: Map, sourceId: string) {
  const source = map.getSource(sourceId) as GeoJSONSource | undefined;
  if (source) {
    void source.setData({ type: "FeatureCollection", features: [] });
  }
}

function showDestination(map: Map, location: LocationResult) {
  const data = {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        properties: { kind: "destination" },
        geometry: {
          type: "Point" as const,
          coordinates: [location.longitude, location.latitude],
        },
      },
    ],
  };
  const source = map.getSource(DESTINATION_SOURCE_ID) as
    | GeoJSONSource
    | undefined;
  if (source) {
    void source.setData(data);
  } else {
    map.addSource(DESTINATION_SOURCE_ID, { type: "geojson", data });
    map.addLayer({
      id: DESTINATION_DOT_LAYER_ID,
      type: "circle",
      source: DESTINATION_SOURCE_ID,
      paint: {
        "circle-color": "#dc2626",
        "circle-radius": 8,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 3,
      },
    });
  }
  map.easeTo({
    center: [location.longitude, location.latitude],
    duration: 800,
    zoom: Math.max(map.getZoom(), ORIGIN_ZOOM),
  });
}

function showWaypoints(map: Map, waypoints: LocationResult[]) {
  const data = {
    type: "FeatureCollection" as const,
    features: waypoints.map((location, index) => ({
      type: "Feature" as const,
      properties: { index: index + 1 },
      geometry: {
        type: "Point" as const,
        coordinates: [location.longitude, location.latitude],
      },
    })),
  };
  const source = map.getSource(WAYPOINT_SOURCE_ID) as GeoJSONSource | undefined;
  if (source) {
    void source.setData(data);
  } else {
    map.addSource(WAYPOINT_SOURCE_ID, { type: "geojson", data });
    map.addLayer({
      id: WAYPOINT_DOT_LAYER_ID,
      type: "circle",
      source: WAYPOINT_SOURCE_ID,
      paint: {
        "circle-color": "#f59e0b",
        "circle-radius": 7,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 3,
      },
    });
  }
}

function showRoute(map: Map, route: ComputedRoute, fitToRoute: boolean) {
  const data = {
    type: "Feature" as const,
    properties: {},
    geometry: route.geometry,
  };
  const source = map.getSource(ROUTE_SOURCE_ID) as GeoJSONSource | undefined;
  if (source) {
    void source.setData(data);
  } else {
    map.addSource(ROUTE_SOURCE_ID, { type: "geojson", data });
    map.addLayer({
      id: ROUTE_CASING_LAYER_ID,
      type: "line",
      source: ROUTE_SOURCE_ID,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#ffffff", "line-opacity": 0.9, "line-width": 8 },
    });
    map.addLayer({
      id: ROUTE_LINE_LAYER_ID,
      type: "line",
      source: ROUTE_SOURCE_ID,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#2563eb", "line-opacity": 0.9, "line-width": 5 },
    });
  }

  if (!fitToRoute) return;
  const coordinates = route.geometry.coordinates.flat();
  const first = coordinates[0];
  if (!first) return;
  const bounds: [[number, number], [number, number]] = [
    [first[0]!, first[1]!],
    [first[0]!, first[1]!],
  ];
  for (const coordinate of coordinates.slice(1)) {
    bounds[0][0] = Math.min(bounds[0][0], coordinate[0]!);
    bounds[0][1] = Math.min(bounds[0][1], coordinate[1]!);
    bounds[1][0] = Math.max(bounds[1][0], coordinate[0]!);
    bounds[1][1] = Math.max(bounds[1][1], coordinate[1]!);
  }
  map.fitBounds(bounds, { duration: 800, maxZoom: ORIGIN_ZOOM, padding: 80 });
}

export function MapView({
  apiKey = import.meta.env.VITE_GEOAPIFY_MAP_API_KEY,
  className = "min-h-96",
  origin = null,
  destination = null,
  waypoints = [],
  route = null,
  navigationPosition = null,
  isNavigating = false,
  onOriginChange,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map | null>(null);
  const isMountedRef = useRef(true);
  const isManualSelectionRef = useRef(false);
  const locationRequestRef = useRef(0);
  const onOriginChangeRef = useRef(onOriginChange);
  const [status, setStatus] = useState<MapStatus>("loading");
  const [locationStatus, setLocationStatus] =
    useState<LocationStatus>("idle");
  const [locationMessage, setLocationMessage] = useState<string | null>(null);
  const normalizedApiKey = apiKey?.trim() ?? "";

  useEffect(() => {
    onOriginChangeRef.current = onOriginChange;
  }, [onOriginChange]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const container = containerRef.current;

    if (!container || !normalizedApiKey) {
      return;
    }

    let isActive = true;
    let hasLoaded = false;
    let map: Map | undefined;

    setStatus("loading");

    try {
      map = new Map({
        attributionControl: { compact: true },
        center: ST_JOHNS_CENTER,
        container,
        interactive: true,
        style: getMapStyleUrl(normalizedApiKey),
        zoom: DEFAULT_ZOOM,
      });
      mapRef.current = map;

      map.addControl(
        new NavigationControl({ showCompass: true, showZoom: true }),
        "top-right",
      );
      map.addControl(new FullscreenControl(), "top-right");
      map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");

      map.on("load", () => {
        hasLoaded = true;
        map?.resize();

        if (isActive) {
          setStatus("ready");
        }
      });

      map.on("error", () => {
        if (isActive && !hasLoaded) {
          setStatus("error");
        }
      });

      map.on("click", (event) => {
        const activeMap = mapRef.current;

        if (!isManualSelectionRef.current || !activeMap) {
          return;
        }

        const position: OriginPosition = {
          latitude: event.lngLat.lat,
          longitude: event.lngLat.lng,
        };

        if (!isValidOriginPosition(position)) {
          setLocationStatus("error");
          setLocationMessage("Choose a valid point within the map.");
          return;
        }

        isManualSelectionRef.current = false;
        activeMap.getCanvas().style.removeProperty("cursor");
        showOrigin(activeMap, position);
        onOriginChangeRef.current?.(position, "manual");
        setLocationStatus("selected");
        setLocationMessage("Origin selected on the map.");
      });
    } catch {
      setStatus("error");
    }

    return () => {
      isActive = false;
      isManualSelectionRef.current = false;
      locationRequestRef.current += 1;
      mapRef.current = null;
      map?.remove();
    };
  }, [normalizedApiKey]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    if (navigationPosition ?? origin) {
      showOrigin(map, navigationPosition ?? origin!);
    } else {
      clearSource(map, ORIGIN_SOURCE_ID);
    }
  }, [navigationPosition, origin, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    if (destination) {
      showDestination(map, destination);
    } else {
      clearSource(map, DESTINATION_SOURCE_ID);
    }
  }, [destination, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready" || !origin || !destination || isNavigating) return;
    map.fitBounds(
      [
        [
          Math.min(origin.longitude, destination.longitude),
          Math.min(origin.latitude, destination.latitude),
        ],
        [
          Math.max(origin.longitude, destination.longitude),
          Math.max(origin.latitude, destination.latitude),
        ],
      ],
      { duration: 800, maxZoom: ORIGIN_ZOOM, padding: 80 },
    );
  }, [destination, isNavigating, origin, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    if (waypoints.length) {
      showWaypoints(map, waypoints);
    } else {
      clearSource(map, WAYPOINT_SOURCE_ID);
    }
  }, [status, waypoints]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    if (route) {
      showRoute(map, route, !isNavigating);
    } else {
      clearSource(map, ROUTE_SOURCE_ID);
    }
  }, [isNavigating, route, status]);

  const missingApiKey = !normalizedApiKey;

  function stopManualSelection() {
    isManualSelectionRef.current = false;
    mapRef.current?.getCanvas().style.removeProperty("cursor");
  }

  function handleMyLocation() {
    const map = mapRef.current;
    const geolocation = navigator.geolocation;
    const requestId = locationRequestRef.current + 1;
    locationRequestRef.current = requestId;

    if (!map || status !== "ready") {
      return;
    }

    stopManualSelection();

    if (!geolocation) {
      setLocationStatus("error");
      setLocationMessage(
        "Location isn't available in this browser. Choose an origin on the map instead.",
      );
      return;
    }

    setLocationStatus("locating");
    setLocationMessage("Finding your location…");

    geolocation.getCurrentPosition(
      (result) => {
        if (
          !isMountedRef.current ||
          !mapRef.current ||
          requestId !== locationRequestRef.current
        ) {
          return;
        }

        const position: OriginPosition = {
          accuracyMeters: result.coords.accuracy,
          latitude: result.coords.latitude,
          longitude: result.coords.longitude,
        };

        if (!isValidOriginPosition(position)) {
          setLocationStatus("error");
          setLocationMessage(
            "The browser returned an invalid location. Choose an origin on the map instead.",
          );
          return;
        }

        showOrigin(mapRef.current, position);
        onOriginChangeRef.current?.(position, "gps");
        setLocationStatus("selected");
        setLocationMessage("Using your current location as the origin.");
      },
      (error) => {
        if (
          !isMountedRef.current ||
          requestId !== locationRequestRef.current
        ) {
          return;
        }

        setLocationStatus("error");
        setLocationMessage(getGeolocationErrorMessage(error.code));
      },
      { enableHighAccuracy: true, maximumAge: 60_000, timeout: 10_000 },
    );
  }

  function handleManualSelection() {
    const map = mapRef.current;

    if (!map || status !== "ready") {
      return;
    }

    locationRequestRef.current += 1;

    if (isManualSelectionRef.current) {
      stopManualSelection();
      setLocationStatus("idle");
      setLocationMessage(null);
      return;
    }

    isManualSelectionRef.current = true;
    map.getCanvas().style.cursor = "crosshair";
    setLocationStatus("manual");
    setLocationMessage("Click the map to choose your origin.");
  }

  return (
    <section
      aria-label="Map of St. John's, Newfoundland"
      className={`relative overflow-hidden bg-slate-100 ${className}`}
    >
      <div className="absolute inset-0">
        <div ref={containerRef} className="h-full w-full" />
      </div>

      {status === "ready" ? (
        <div className="absolute top-3 left-3 z-10 flex max-w-[calc(100%-5rem)] flex-col items-start gap-2">
          <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <button
              type="button"
              onClick={handleMyLocation}
              disabled={locationStatus === "locating"}
              className="inline-flex min-h-11 items-center gap-2 px-3.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:text-slate-400"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className={`h-5 w-5 ${locationStatus === "locating" ? "animate-spin" : "text-blue-600"}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
              </svg>
              {locationStatus === "locating" ? "Locating…" : "My location"}
            </button>
            <button
              type="button"
              onClick={handleManualSelection}
              className="inline-flex min-h-11 items-center gap-2 border-l border-slate-200 px-3.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-5 w-5 text-blue-600"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" />
                <circle cx="12" cy="10" r="2.5" />
              </svg>
              {locationStatus === "manual" ? "Cancel" : "Choose origin"}
            </button>
          </div>

          {locationMessage ? (
            <p
              role={locationStatus === "error" ? "alert" : "status"}
              className={`max-w-sm rounded-lg border bg-white px-3 py-2 text-sm leading-5 shadow-sm ${
                locationStatus === "error"
                  ? "border-red-200 text-red-700"
                  : "border-slate-200 text-slate-700"
              }`}
            >
              {locationMessage}
            </p>
          ) : null}
        </div>
      ) : null}

      {missingApiKey ? (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <div
            role="alert"
            className="max-w-md rounded-lg border border-amber-200 bg-white p-5 text-center shadow-sm"
          >
            <h2 className="font-semibold text-slate-900">Map unavailable</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Add VITE_GEOAPIFY_MAP_API_KEY to the root .env file, then restart
              the frontend development server.
            </p>
          </div>
        </div>
      ) : status === "loading" ? (
        <div
          role="status"
          className="absolute inset-0 flex items-center justify-center bg-slate-100/90 text-sm font-medium text-slate-600"
        >
          Loading map…
        </div>
      ) : status === "error" ? (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <div
            role="alert"
            className="max-w-md rounded-lg border border-red-200 bg-white p-5 text-center shadow-sm"
          >
            <h2 className="font-semibold text-slate-900">Map couldn't load</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Check the map credentials and network connection, then refresh
              the page.
            </p>
          </div>
        </div>
      ) : null}
    </section>
  );
}
