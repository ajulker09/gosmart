import type { ComputedRoute, RouteCoordinate } from "@gosmart/shared";

export interface RoutingProvider {
  computeRoute(points: RouteCoordinate[], signal?: AbortSignal): Promise<ComputedRoute>;
}
