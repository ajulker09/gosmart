import type { ComputedRoute, RouteCoordinate } from "@gosmart/shared";
import type { RoutingProvider } from "./routes.types.js";
import { geoapifyRouteResponseSchema } from "./routes.validation.js";

const ROUTING_URL = "https://api.geoapify.com/v1/routing";
const DEFAULT_TIMEOUT_MS = 10_000;

export class RouteNotFoundError extends Error {}
export class RoutingProviderTimeoutError extends Error {}
export class RoutingProviderUnavailableError extends Error {}

export class GeoapifyRoutingProvider implements RoutingProvider {
  constructor(
    private readonly apiKey: () => string | undefined = () =>
      process.env.GEOAPIFY_API_KEY,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {}

  async computeRoute(
    points: RouteCoordinate[],
    signal?: AbortSignal,
    throughStop = false,
  ): Promise<ComputedRoute> {
    const apiKey = this.apiKey()?.trim();
    if (!apiKey) throw new RoutingProviderUnavailableError();

    const url = new URL(ROUTING_URL);
    url.searchParams.set(
      "waypoints",
      points.map((point) => `${point.latitude},${point.longitude}`).join("|"),
    );
    url.searchParams.set("mode", "drive");
    if (throughStop) url.searchParams.set("intermediate_waypoint_mode", "through_stop");
    url.searchParams.set("details", "instruction_details");
    url.searchParams.set("lang", "en");
    url.searchParams.set("apiKey", apiKey);

    try {
      const response = await this.fetchImplementation(url, {
        headers: { Accept: "application/geo+json, application/json" },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) throw new RoutingProviderUnavailableError();

      const parsed = geoapifyRouteResponseSchema.safeParse(await response.json());
      if (!parsed.success) throw new RoutingProviderUnavailableError();
      const feature = parsed.data.features[0];
      if (!feature) throw new RouteNotFoundError();

      const route: ComputedRoute = {
        geometry: feature.geometry,
        distanceMeters: feature.properties.distance,
        durationSeconds: feature.properties.time,
        legs: feature.properties.legs.map((leg) => ({
          distanceMeters: leg.distance,
          durationSeconds: leg.time,
          instructions: leg.steps.flatMap((step) =>
            step.instruction
              ? [
                  {
                    text: step.instruction.text,
                    distanceMeters: step.distance,
                    durationSeconds: step.time,
                  },
                ]
              : [],
          ),
        })),
      };
      if (throughStop) {
        const [approach, first, ...remaining] = route.legs;
        if (!approach || !first || route.legs.length !== points.length - 1) {
          throw new RoutingProviderUnavailableError();
        }
        // The shaping point is not a visit. Keep the provider's geometry and
        // totals, but remove the artificial arrival instruction at the join.
        route.legs = [
          {
            distanceMeters: approach.distanceMeters + first.distanceMeters,
            durationSeconds: approach.durationSeconds + first.durationSeconds,
            instructions: [
              ...approach.instructions.filter((step) => step.distanceMeters > 0),
              ...first.instructions,
            ],
          },
          ...remaining,
        ];
      }
      return route;
    } catch (error) {
      if (
        error instanceof RouteNotFoundError ||
        error instanceof RoutingProviderUnavailableError
      ) {
        throw error;
      }
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new RoutingProviderTimeoutError();
      }
      throw new RoutingProviderUnavailableError();
    }
  }
}

export const geoapifyRoutingProvider = new GeoapifyRoutingProvider();
