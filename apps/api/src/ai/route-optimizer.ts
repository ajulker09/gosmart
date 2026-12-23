import type { ComputedRoute, LocationResult } from "@gosmart/shared";
import type { StructuredConstraint } from "./ai.schemas.js";
import type { ConstraintEngineResult } from "./constraint-engine.js";

export const MAX_ALONG_ROUTE_EVALUATIONS = 3;
export const MAX_REORDER_CANDIDATES = 6;
export const MAX_ALTERNATIVES = 4;

export interface RouteAlternative {
  id: string;
  origin: LocationResult;
  destination: LocationResult;
  waypoints: LocationResult[];
  route: ComputedRoute;
  extraDistanceMeters: number;
  extraDurationSeconds: number;
  evaluation: ConstraintEngineResult;
}

function preferenceOrder(constraints: StructuredConstraint[]): StructuredConstraint[] {
  return constraints.filter((constraint) =>
    constraint.strength === "soft" ||
    constraint.type.startsWith("minimize_") ||
    constraint.type.startsWith("prefer_"),
  );
}

function compareNumber(left: number, right: number): number {
  return left === right ? 0 : left < right ? -1 : 1;
}

export function rankAlternatives(
  alternatives: RouteAlternative[],
  constraints: StructuredConstraint[],
): RouteAlternative[] {
  const preferences = preferenceOrder(constraints);
  return [...alternatives].sort((left, right) => {
    const feasibilityRank = (value: RouteAlternative) =>
      value.evaluation.feasibility === "feasible" ? 0 : value.evaluation.feasibility === "unknown" ? 1 : 2;
    const feasible = compareNumber(feasibilityRank(left), feasibilityRank(right));
    if (feasible !== 0) return feasible;

    for (const preference of preferences) {
      if (preference.type === "minimize_driving_time") {
        const result = compareNumber(left.route.durationSeconds, right.route.durationSeconds);
        if (result !== 0) return result;
      } else if (preference.type === "minimize_distance") {
        const result = compareNumber(left.route.distanceMeters, right.route.distanceMeters);
        if (result !== 0) return result;
      } else if (preference.type === "minimize_detours" || preference.type === "prefer_convenient_stop") {
        const result = compareNumber(left.extraDurationSeconds, right.extraDurationSeconds)
          || compareNumber(left.extraDistanceMeters, right.extraDistanceMeters);
        if (result !== 0) return result;
      } else if (preference.type === "prefer_business" || preference.type === "prefer_category") {
        const leftMatch = left.waypoints.some((waypoint) =>
          (preference.target ?? preference.wording).toLocaleLowerCase().split(/\s+/).some((token) =>
            `${waypoint.name ?? ""} ${waypoint.label}`.toLocaleLowerCase().includes(token),
          ),
        ) ? 0 : 1;
        const rightMatch = right.waypoints.some((waypoint) =>
          (preference.target ?? preference.wording).toLocaleLowerCase().split(/\s+/).some((token) =>
            `${waypoint.name ?? ""} ${waypoint.label}`.toLocaleLowerCase().includes(token),
          ),
        ) ? 0 : 1;
        const result = compareNumber(leftMatch, rightMatch);
        if (result !== 0) return result;
      }
    }

    return compareNumber(left.extraDistanceMeters, right.extraDistanceMeters)
      || compareNumber(left.route.durationSeconds, right.route.durationSeconds);
  });
}

export function rankingExplanation(selected: RouteAlternative, alternatives: RouteAlternative[]): string {
  const others = alternatives.length - 1;
  if (selected.evaluation.feasibility !== "feasible") {
    return "No evaluated alternative satisfied every hard constraint.";
  }
  if (others <= 0) {
    return "This is the verified route that satisfies the stated requirements.";
  }
  return `Selected from ${alternatives.length} evaluated alternatives because it satisfies the hard constraints and best matches the stated preferences. This is not a claim of a globally optimal route.`;
}

export function waypointPermutations<T>(items: T[], limit = MAX_REORDER_CANDIDATES): T[][] {
  if (items.length <= 1) return [items];
  if (items.length > 3) {
    const swaps: T[][] = [items];
    for (let index = 0; index < items.length - 1 && swaps.length < limit; index += 1) {
      const next = [...items];
      const current = next[index]!;
      next[index] = next[index + 1]!;
      next[index + 1] = current;
      swaps.push(next);
    }
    return swaps;
  }
  const results: T[][] = [];
  const visit = (remaining: T[], prefix: T[]) => {
    if (results.length >= limit) return;
    if (remaining.length === 0) {
      results.push(prefix);
      return;
    }
    remaining.forEach((item, index) => {
      visit([...remaining.slice(0, index), ...remaining.slice(index + 1)], [...prefix, item]);
    });
  };
  visit(items, []);
  return results;
}
