import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import {
  requireAuthentication,
  requireTrustedOrigin,
} from "../auth/auth.middleware.js";
import {
  RouteNotFoundError,
  RoutingProviderTimeoutError,
} from "./geoapify-routing.provider.js";
import { routeService, RouteService } from "./routes.service.js";
import { computeRouteRequestSchema } from "./routes.validation.js";

export const routesRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many route requests" },
});

export function createRoutesRouter(service: RouteService = routeService) {
  const router = Router();

  router.post(
    "/compute",
    requireTrustedOrigin,
    requireAuthentication,
    routesRateLimit,
    async (request, response) => {
      const parsed = computeRouteRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({ error: "Invalid route request" });
        return;
      }

      try {
        const route = await service.compute(parsed.data);
        response.json({ route });
      } catch (error) {
        if (error instanceof RouteNotFoundError) {
          response.status(404).json({ error: "No route was found" });
          return;
        }
        if (error instanceof RoutingProviderTimeoutError) {
          response.status(504).json({ error: "Route calculation timed out" });
          return;
        }
        console.error("Routing provider request failed");
        response
          .status(503)
          .json({ error: "Route calculation is temporarily unavailable" });
      }
    },
  );

  return router;
}

export const routesRouter = createRoutesRouter();
