import type { ComputedRoute, RouteInstruction } from "@gosmart/shared";
import type { OriginPosition } from "../../components/map/geolocation";

const EARTH_RADIUS_METERS = 6_371_008.8;

export interface NavigationProgress {
  distanceFromRouteMeters: number;
  geometryProgressMeters: number;
  fractionTravelled: number;
  remainingGeometry: ComputedRoute["geometry"];
  remainingDistanceMeters: number;
  remainingDurationSeconds: number;
  upcomingInstruction: RouteInstruction | null;
  visitedWaypointCount: number;
}

function radians(value: number) {
  return (value * Math.PI) / 180;
}

export function distanceMeters(
  first: Pick<OriginPosition, "latitude" | "longitude">,
  second: Pick<OriginPosition, "latitude" | "longitude">,
) {
  const latitudeDelta = radians(second.latitude - first.latitude);
  const longitudeDelta = radians(second.longitude - first.longitude);
  const firstLatitude = radians(first.latitude);
  const secondLatitude = radians(second.latitude);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(firstLatitude) *
      Math.cos(secondLatitude) *
      Math.sin(longitudeDelta / 2) ** 2;
  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function segmentProjection(
  position: OriginPosition,
  start: number[],
  end: number[],
) {
  const latitudeScale = 111_320;
  const longitudeScale = latitudeScale * Math.cos(radians(position.latitude));
  const startX = (start[0]! - position.longitude) * longitudeScale;
  const startY = (start[1]! - position.latitude) * latitudeScale;
  const endX = (end[0]! - position.longitude) * longitudeScale;
  const endY = (end[1]! - position.latitude) * latitudeScale;
  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const lengthSquared = deltaX ** 2 + deltaY ** 2;
  const fraction = lengthSquared
    ? Math.max(0, Math.min(1, -(startX * deltaX + startY * deltaY) / lengthSquared))
    : 0;
  const projectedX = startX + fraction * deltaX;
  const projectedY = startY + fraction * deltaY;
  return {
    distance: Math.hypot(projectedX, projectedY),
    fraction,
    coordinate: [
      start[0]! + (end[0]! - start[0]!) * fraction,
      start[1]! + (end[1]! - start[1]!) * fraction,
    ],
  };
}

export function bearingDegrees(start: number[], end: number[]) {
  const firstLatitude = radians(start[1]!);
  const secondLatitude = radians(end[1]!);
  const longitudeDelta = radians(end[0]! - start[0]!);
  const y = Math.sin(longitudeDelta) * Math.cos(secondLatitude);
  const x =
    Math.cos(firstLatitude) * Math.sin(secondLatitude) -
    Math.sin(firstLatitude) * Math.cos(secondLatitude) * Math.cos(longitudeDelta);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function routeGeometryLength(route: ComputedRoute) {
  return route.geometry.coordinates.reduce(
    (total, line) =>
      total +
      line.slice(1).reduce((lineTotal, coordinate, index) => {
        const previous = line[index]!;
        return (
          lineTotal +
          distanceMeters(
            { longitude: previous[0]!, latitude: previous[1]! },
            { longitude: coordinate[0]!, latitude: coordinate[1]! },
          )
        );
      }, 0),
    0,
  );
}

const PROGRESS_MATCH_TOLERANCE_METERS = 10;

export function getNavigationProgress(
  route: ComputedRoute,
  position: OriginPosition,
  previousGeometryProgressMeters?: number,
): NavigationProgress {
  const geometryLength = routeGeometryLength(route);
  let distanceBeforeSegment = 0;
  const candidates: Array<{
    distance: number;
    progress: number;
    lineIndex: number;
    segmentIndex: number;
    coordinate: number[];
  }> = [];

  for (let lineIndex = 0; lineIndex < route.geometry.coordinates.length; lineIndex += 1) {
    const line = route.geometry.coordinates[lineIndex]!;
    for (let index = 1; index < line.length; index += 1) {
      const start = line[index - 1]!;
      const end = line[index]!;
      const length = distanceMeters(
        { longitude: start[0]!, latitude: start[1]! },
        { longitude: end[0]!, latitude: end[1]! },
      );
      const projection = segmentProjection(position, start, end);
      candidates.push({
        distance: projection.distance,
        progress: distanceBeforeSegment + length * projection.fraction,
        lineIndex,
        segmentIndex: index,
        coordinate: projection.coordinate,
      });
      distanceBeforeSegment += length;
    }
  }

  let nearest = candidates[0] ?? {
    distance: Number.POSITIVE_INFINITY,
    progress: 0,
    lineIndex: 0,
    segmentIndex: 1,
    coordinate: [],
  };
  for (const candidate of candidates) {
    if (candidate.distance < nearest.distance) nearest = candidate;
  }

  // A route can travel the same road twice, for example into and out of a stop.
  // Prefer the matching segment that continues from the previous progress.
  if (previousGeometryProgressMeters !== undefined) {
    const eligible = candidates.filter(
      (candidate) =>
        candidate.distance <= nearest.distance + PROGRESS_MATCH_TOLERANCE_METERS,
    );
    const continuing = eligible.filter(
      (candidate) => candidate.progress + 15 >= previousGeometryProgressMeters,
    );
    const choices = continuing.length ? continuing : eligible;
    for (const candidate of choices) {
      const candidateGap = Math.abs(candidate.progress - previousGeometryProgressMeters);
      const nearestGap = Math.abs(nearest.progress - previousGeometryProgressMeters);
      const nearestExcluded =
        continuing.length > 0 && nearest.progress + 15 < previousGeometryProgressMeters;
      if (nearestExcluded || candidateGap < nearestGap) {
        nearest = candidate;
      }
    }
  }

  const nearestDistance = nearest.distance;
  const nearestGeometryProgress = nearest.progress;
  const nearestLineIndex = nearest.lineIndex;
  const nearestSegmentIndex = nearest.segmentIndex;
  const nearestCoordinate = nearest.coordinate.length ? nearest.coordinate : null;

  const fraction = geometryLength
    ? Math.max(0, Math.min(1, nearestGeometryProgress / geometryLength))
    : 0;
  const remainingCoordinates = route.geometry.coordinates
    .slice(nearestLineIndex)
    .map((line, relativeIndex) =>
      relativeIndex === 0 && nearestCoordinate
        ? [nearestCoordinate, ...line.slice(nearestSegmentIndex)]
        : line,
    )
    .filter((line) => line.length >= 2);
  const travelledMeters = route.distanceMeters * fraction;
  const remainingDistanceMeters = Math.max(0, route.distanceMeters - travelledMeters);
  const remainingDurationSeconds = Math.max(
    0,
    route.durationSeconds * (1 - fraction),
  );

  let instructionEnd = 0;
  let upcomingInstruction: RouteInstruction | null = null;
  for (const instruction of route.legs.flatMap((leg) => leg.instructions)) {
    instructionEnd += instruction.distanceMeters;
    if (!upcomingInstruction && instructionEnd > travelledMeters) {
      upcomingInstruction = instruction;
    }
  }

  let legEnd = 0;
  let completedLegs = 0;
  for (const leg of route.legs) {
    legEnd += leg.distanceMeters;
    if (travelledMeters >= legEnd) completedLegs += 1;
  }

  return {
    distanceFromRouteMeters: nearestDistance,
    geometryProgressMeters: nearestGeometryProgress,
    fractionTravelled: fraction,
    remainingGeometry: {
      type: "MultiLineString",
      coordinates: remainingCoordinates,
    },
    remainingDistanceMeters,
    remainingDurationSeconds,
    upcomingInstruction,
    visitedWaypointCount: Math.min(completedLegs, Math.max(0, route.legs.length - 1)),
  };
}

export function routeEndpoint(route: ComputedRoute) {
  const last = route.geometry.coordinates.at(-1)?.at(-1);
  return last ? { longitude: last[0]!, latitude: last[1]! } : null;
}

export function positionAlongRoute(route: ComputedRoute, targetMeters: number) {
  let remaining = Math.max(0, targetMeters);
  for (const line of route.geometry.coordinates) {
    for (let index = 1; index < line.length; index += 1) {
      const start = line[index - 1]!;
      const end = line[index]!;
      const length = distanceMeters(
        { longitude: start[0]!, latitude: start[1]! },
        { longitude: end[0]!, latitude: end[1]! },
      );
      if (remaining <= length) {
        const fraction = length ? remaining / length : 0;
        return {
          longitude: start[0]! + (end[0]! - start[0]!) * fraction,
          latitude: start[1]! + (end[1]! - start[1]!) * fraction,
          accuracyMeters: 5,
          headingDegrees: bearingDegrees(start, end),
        };
      }
      remaining -= length;
    }
  }
  const lastLine = route.geometry.coordinates.at(-1);
  const last = lastLine?.at(-1);
  return last
    ? {
        longitude: last[0]!,
        latitude: last[1]!,
        accuracyMeters: 5,
        headingDegrees:
          lastLine && lastLine.length >= 2
            ? bearingDegrees(lastLine.at(-2)!, last)
            : 0,
      }
    : null;
}

export function createWrongTurnTarget(
  position: OriginPosition,
  distance = 350,
) {
  const heading = ((position.headingDegrees ?? 0) + 90) % 360;
  const angularDistance = distance / EARTH_RADIUS_METERS;
  const startLatitude = radians(position.latitude);
  const startLongitude = radians(position.longitude);
  const bearing = radians(heading);
  const latitude = Math.asin(
    Math.sin(startLatitude) * Math.cos(angularDistance) +
      Math.cos(startLatitude) * Math.sin(angularDistance) * Math.cos(bearing),
  );
  const longitude =
    startLongitude +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(startLatitude),
      Math.cos(angularDistance) - Math.sin(startLatitude) * Math.sin(latitude),
    );
  return {
    latitude: (latitude * 180) / Math.PI,
    longitude: (longitude * 180) / Math.PI,
  };
}
