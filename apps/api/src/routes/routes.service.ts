import type { ComputeRouteRequest } from "@gosmart/shared";
import { geoapifyRoutingProvider } from "./geoapify-routing.provider.js";
import type { RoutingProvider } from "./routes.types.js";

export class RouteService {
  constructor(private readonly provider: RoutingProvider) {}

  compute(request: ComputeRouteRequest) {
    return this.provider.computeRoute([
      request.origin,
      ...request.waypoints,
      request.destination,
    ]);
  }
}

export const routeService = new RouteService(geoapifyRoutingProvider);
