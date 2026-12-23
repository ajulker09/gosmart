const EARTH_RADIUS_METERS = 6_371_008.8;
const ACCURACY_CIRCLE_SIDES = 64;
const MAX_RENDERED_ACCURACY_METERS = 100_000;

export interface OriginPosition {
  accuracyMeters?: number;
  headingDegrees?: number;
  latitude: number;
  longitude: number;
}

interface OriginFeature {
  type: "Feature";
  properties: { bearing?: number; kind: "accuracy" | "origin" };
  geometry:
    | { type: "Point"; coordinates: [number, number] }
    | { type: "Polygon"; coordinates: [Array<[number, number]>] };
}

export interface OriginFeatureCollection {
  type: "FeatureCollection";
  features: OriginFeature[];
}

function degreesToRadians(value: number) {
  return (value * Math.PI) / 180;
}

function radiansToDegrees(value: number) {
  return (value * 180) / Math.PI;
}

function createAccuracyRing(position: OriginPosition) {
  const angularDistance =
    Math.min(
      position.accuracyMeters ?? 0,
      MAX_RENDERED_ACCURACY_METERS,
    ) / EARTH_RADIUS_METERS;
  const latitude = degreesToRadians(position.latitude);
  const longitude = degreesToRadians(position.longitude);
  const ring: Array<[number, number]> = [];

  for (let side = 0; side <= ACCURACY_CIRCLE_SIDES; side += 1) {
    const bearing = (side / ACCURACY_CIRCLE_SIDES) * Math.PI * 2;
    const destinationLatitude = Math.asin(
      Math.sin(latitude) * Math.cos(angularDistance) +
        Math.cos(latitude) * Math.sin(angularDistance) * Math.cos(bearing),
    );
    const destinationLongitude =
      longitude +
      Math.atan2(
        Math.sin(bearing) *
          Math.sin(angularDistance) *
          Math.cos(latitude),
        Math.cos(angularDistance) -
          Math.sin(latitude) * Math.sin(destinationLatitude),
      );

    ring.push([
      radiansToDegrees(destinationLongitude),
      radiansToDegrees(destinationLatitude),
    ]);
  }

  return ring;
}

export function isValidOriginPosition(position: OriginPosition) {
  return (
    Number.isFinite(position.longitude) &&
    position.longitude >= -180 &&
    position.longitude <= 180 &&
    Number.isFinite(position.latitude) &&
    position.latitude >= -90 &&
    position.latitude <= 90 &&
    (position.accuracyMeters === undefined ||
      (Number.isFinite(position.accuracyMeters) &&
        position.accuracyMeters >= 0))
  );
}

export function createOriginFeatureCollection(
  position: OriginPosition,
): OriginFeatureCollection {
  const features: OriginFeature[] = [];

  if (position.accuracyMeters !== undefined && position.accuracyMeters > 0) {
    features.push({
      type: "Feature",
      properties: { kind: "accuracy" },
      geometry: {
        type: "Polygon",
        coordinates: [createAccuracyRing(position)],
      },
    });
  }

  features.push({
    type: "Feature",
    properties: {
      kind: "origin",
      ...(position.headingDegrees === undefined
        ? {}
        : { bearing: position.headingDegrees }),
    },
    geometry: {
      type: "Point",
      coordinates: [position.longitude, position.latitude],
    },
  });

  return { type: "FeatureCollection", features };
}

export const GEOLOCATION_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  maximumAge: 60_000,
  timeout: 10_000,
};

export type BrowserLocationFailure = "denied" | "unavailable" | "timeout";

export type BrowserLocationResult =
  | { status: "granted"; position: OriginPosition; capturedAt: string }
  | { status: BrowserLocationFailure; message: string };

export function requestBrowserLocation(): Promise<BrowserLocationResult> {
  const geolocation = navigator.geolocation;
  if (!geolocation) {
    return Promise.resolve({
      status: "unavailable",
      message: "Location isn't available in this browser. Choose a starting address instead.",
    });
  }

  return new Promise((resolve) => {
    geolocation.getCurrentPosition(
      (result) => {
        const position: OriginPosition = {
          accuracyMeters: result.coords.accuracy,
          latitude: result.coords.latitude,
          longitude: result.coords.longitude,
        };
        if (!isValidOriginPosition(position)) {
          resolve({
            status: "unavailable",
            message: "The browser returned an invalid location. Choose a starting address instead.",
          });
          return;
        }
        resolve({
          status: "granted",
          position,
          capturedAt: new Date(result.timestamp || Date.now()).toISOString(),
        });
      },
      (error) => {
        const status: BrowserLocationFailure =
          error.code === 1 ? "denied" : error.code === 3 ? "timeout" : "unavailable";
        resolve({ status, message: getGeolocationErrorMessage(error.code) });
      },
      GEOLOCATION_OPTIONS,
    );
  });
}

export function getGeolocationErrorMessage(code: number) {
  switch (code) {
    case 1:
      return "Location permission was denied. Choose an origin on the map instead.";
    case 2:
      return "Your location is currently unavailable. Choose an origin on the map instead.";
    case 3:
      return "Finding your location took too long. Try again or choose an origin on the map.";
    default:
      return "We couldn't determine your location. Choose an origin on the map instead.";
  }
}
