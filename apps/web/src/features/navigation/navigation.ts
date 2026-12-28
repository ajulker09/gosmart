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

export function routeGeometryLength(route: ComputedRoute) {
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

// Smooth the marker's bearing around a bend while keeping its centre on the road.
export function simulatedPosition(route: ComputedRoute, metres: number, previousHeading?: number) {
  const position = positionAlongRoute(route, metres);
  if (!position) return null;
  const before = positionAlongRoute(route, metres - 16)!;
  const after = positionAlongRoute(route, metres + 16)!;
  if (distanceMeters(before, after) > 1) {
    position.headingDegrees = bearingDegrees(
      [before.longitude, before.latitude],
      [after.longitude, after.latitude],
    );
  }
  // Spread sharp turns over successive updates, including across a route handoff.
  if (previousHeading !== undefined) {
    const delta = (position.headingDegrees - previousHeading + 540) % 360 - 180;
    const rotation = Math.max(-45, Math.min(45, delta));
    position.headingDegrees = (previousHeading + rotation + 360) % 360;
  }
  return position;
}

function probePoint(position: OriginPosition, heading: number, distance: number) {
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

function angleDifference(a: number, b: number) {
  return Math.abs((a - b + 540) % 360 - 180);
}

/** Search hints only. The simulator never drives to a probe coordinate directly. */
export function wrongTurnProbes(route: ComputedRoute, travelled: number) {
  const length = routeGeometryLength(route);
  const current = positionAlongRoute(route, travelled);
  if (!current || length - travelled < 100) return [];
  let junction = current;
  for (let offset = travelled + 30; offset < Math.min(length - 20, travelled + 450); offset += 10) {
    const before = positionAlongRoute(route, offset - 15)!;
    const after = positionAlongRoute(route, offset + 15)!;
    if (angleDifference(before.headingDegrees, after.headingDegrees) > 45) {
      junction = before;
      break;
    }
  }
  const heading = junction.headingDegrees;
  return [
    probePoint(junction, heading, 480),
    probePoint(junction, heading + 90, 450),
    probePoint(junction, heading - 90, 450),
  ];
}

/** Separate provider legs must meet at the same road point. */
export function connectedGeometry(route: ComputedRoute) {
  const lines = route.geometry.coordinates;
  return lines.every((line, index) => {
    if (!index) return true;
    const previous = lines[index - 1]!.at(-1)!;
    const next = line[0]!;
    return distanceMeters(
      { longitude: previous[0]!, latitude: previous[1]! },
      { longitude: next[0]!, latitude: next[1]! },
    ) <= 2;
  });
}

/** Match the moving vehicle, including its direction, after the network round trip. */
export function forwardMatch(route: ComputedRoute, current: OriginPosition): number | null {
  if (!connectedGeometry(route)) return null;
  const match = getNavigationProgress(route, current);
  if (match.distanceFromRouteMeters > 2 || match.geometryProgressMeters > 250) return null;
  const ahead = positionAlongRoute(route, match.geometryProgressMeters + 8);
  if (!ahead || distanceMeters(current, ahead) < 1) return null;
  const bearing = bearingDegrees([current.longitude, current.latitude], [ahead.longitude, ahead.latitude]);
  if (angleDifference(current.headingDegrees ?? bearing, bearing) > 100) return null;
  const initialHeading = positionAlongRoute(route, match.geometryProgressMeters + 1)!.headingDegrees;
  for (let distance = 5; distance <= 35; distance += 5) {
    const next = positionAlongRoute(route, match.geometryProgressMeters + distance)!;
    if (angleDifference(initialHeading, next.headingDegrees) > 135) return null;
  }
  return match.geometryProgressMeters;
}

export function usableBranch(original: ComputedRoute, branch: ComputedRoute, start: number) {
  if (!connectedGeometry(branch)) return false;
  const length = routeGeometryLength(branch);
  let outside = 0;
  let previous = positionAlongRoute(branch, start);
  if (!previous) return false;
  for (let offset = start + 10; offset < Math.min(length, start + 850); offset += 10) {
    const next = positionAlongRoute(branch, offset)!;
    if (
      distanceMeters(previous, next) > 12 ||
      angleDifference(previous.headingDegrees, next.headingDegrees) > 125
    ) return false;
    previous = next;
    const deviation = getNavigationProgress(original, next).distanceFromRouteMeters;
    outside = deviation > 60 ? outside + 10 : 0;
    if (outside >= 130 && length - offset >= 100) return true;
  }
  return false;
}
