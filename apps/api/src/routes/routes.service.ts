import type { ComputeRouteRequest } from "@gosmart/shared";
import { geoapifyRoutingProvider } from "./geoapify-routing.provider.js";
import type { RoutingProvider } from "./routes.types.js";

export class RouteService {
  constructor(private readonly provider: RoutingProvider) {}

  compute(request: ComputeRouteRequest, signal?: AbortSignal) {
    return this.provider.computeRoute([
      request.origin,
      ...request.waypoints,
      request.destination,
    ], signal);
  }
}

export const routeService = new RouteService(geoapifyRoutingProvider);
