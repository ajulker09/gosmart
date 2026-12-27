import type { ComputedRoute, RouteCoordinate } from "@gosmart/shared";

export interface RoutingProvider {
  computeRoute(points: RouteCoordinate[], signal?: AbortSignal, throughStop?: boolean): Promise<ComputedRoute>;
}
