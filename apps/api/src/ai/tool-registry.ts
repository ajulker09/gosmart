import { PlaceProviderTimeoutError } from "../places/geoapify.provider.js";
import { RoutingProviderTimeoutError } from "../routes/geoapify-routing.provider.js";
import type { ComputedRoute, LocationResult } from "@gosmart/shared";
import { z } from "zod";
import { geoapifyProvider } from "../places/geoapify.provider.js";
import { routeService } from "../routes/routes.service.js";
import { TripNotFoundError, tripsService } from "../trips/trips.service.js";
import { computeRouteRequestSchema, routeCoordinateSchema } from "../routes/routes.validation.js";
import { createTripSchema, tripIdSchema } from "../trips/trips.validation.js";

export const locationSchema = routeCoordinateSchema.extend({
  id: z.string().trim().min(1).max(500), label: z.string().trim().min(1).max(500),
  resultType: z.string(), name: z.string().optional(), addressLine1: z.string().optional(),
  addressLine2: z.string().optional(), city: z.string().optional(), state: z.string().optional(),
  country: z.string().optional(), postcode: z.string().optional(),
  openingHours: z.string().optional(), wheelchair: z.string().optional(), timezone: z.string().optional(),
}).transform(value => value as LocationResult);
const measures = { distanceMeters: z.number().nonnegative(), durationSeconds: z.number().nonnegative() };
const point = z.tuple([routeCoordinateSchema.shape.longitude, routeCoordinateSchema.shape.latitude]);
export const routeSchema = z.object({
  geometry: z.object({ type: z.literal("MultiLineString"), coordinates: z.array(z.array(point).min(2)).min(1) }),
  ...measures,
  legs: z.array(z.object({ ...measures, instructions: z.array(z.object({ text: z.string(), ...measures })) })).min(1),
});

export type ToolFailureCode = "invalid_arguments" | "unauthorized" | "timeout" | "not_found" | "unavailable";
export type ToolResult<T> = { success: true; data: T } | { success: false; error: { code: ToolFailureCode; message: string; retryable: boolean } };
export interface ToolContext { userId: string; canPersist: boolean; signal?: AbortSignal | undefined }
export interface ToolDefinition<I, O> {
  name: string; description: string; inputSchema: z.ZodType<I>; outputSchema: z.ZodType<O>;
  execute(input: I, context: ToolContext): Promise<O>;
}

const geocodeInput = z.object({
  query: z.string().trim().min(2).max(300),
  limit: z.number().int().min(1).max(5),
  proximity: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }).optional(),
});
const nearbyInput = z.object({
  query: z.string().trim().min(2).max(200),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  limit: z.number().int().min(1).max(5),
  radiusMeters: z.number().int().min(1_000).max(50_000).optional(),
});
const estimateInput = z.object({ placeName: z.string().trim().min(1).max(500), category: z.string().trim().min(1).max(300), requestedMinutes: z.number().int().min(0).max(10_080).nullable() });
const estimateOutput = z.object({ estimatedMinutes: z.number().int().nonnegative(), isEstimate: z.boolean(), basis: z.string() });
const listInput = z.object({ limit: z.number().int().min(1).max(20) });
const savedTripSchema = z.object({
  tripId: tripIdSchema, status: z.enum(["PLANNED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]),
  totalDistanceMeters: z.number().nonnegative(), estimatedDurationSeconds: z.number().nonnegative(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), completedAt: z.iso.datetime().nullable(),
  arrivalDeadline: z.iso.datetime().nullable().optional(), constraints: z.unknown().optional(),
  stops: z.array(routeCoordinateSchema.extend({
    stopId: z.string().uuid(), name: z.string().min(1), address: z.string().optional(),
    providerPlaceId: z.string().optional(), position: z.number().int().nonnegative(),
    estimatedDurationSeconds: z.number().nonnegative(), status: z.enum(["PENDING", "VISITED", "SKIPPED"]),
    type: z.enum(["ORIGIN", "WAYPOINT", "DESTINATION"]),
  })).min(2).max(10),
});
type GeocodeInput = z.infer<typeof geocodeInput>;
type NearbyInput = z.infer<typeof nearbyInput>;
type EstimateInput = z.infer<typeof estimateInput>;
type RouteInput = z.infer<typeof computeRouteRequestSchema>;
type CreateTripInput = z.infer<typeof createTripSchema>;

const definitions = {
  geocode_place: {
    name: "geocode_place", description: "Resolve user-provided location text into verified provider candidates. Never choose among multiple plausible candidates without clarification.",
    inputSchema: geocodeInput, outputSchema: z.object({ candidates: z.array(locationSchema) }),
    async execute(input: GeocodeInput, context: ToolContext) {
      const options = {
        signal: context.signal,
        limit: input.limit,
        ...(input.proximity ? { proximity: input.proximity } : {}),
      };
      const geocoded = await geoapifyProvider.forwardGeocode(input.query, options);
      let extras: typeof geocoded = [];
      if (!geocoded.length) {
        context.signal?.throwIfAborted();
        try {
          extras = await geoapifyProvider.autocomplete(input.query, options);
        } catch {
          extras = [];
        }
      }
      const unique = new Map(geocoded.map((candidate) => [candidate.id, candidate]));
      for (const candidate of extras) {
        if (!unique.has(candidate.id)) unique.set(candidate.id, candidate);
      }
      return { candidates: [...unique.values()].slice(0, input.limit) };
    },
  },
  search_nearby_places: {
    name: "search_nearby_places", description: "Search verified places matching a name or category near a supplied verified coordinate or route point.",
    inputSchema: nearbyInput, outputSchema: z.object({ candidates: z.array(locationSchema) }),
    async execute(input: NearbyInput, context: ToolContext) {
      return {
        candidates: await geoapifyProvider.searchNearbyPlaces(input.query, {
          signal: context.signal,
          limit: input.limit,
          proximity: { latitude: input.latitude, longitude: input.longitude },
          ...(input.radiusMeters ? { radiusMeters: input.radiusMeters } : {}),
        }),
      };
    },
  },
  compute_route: {
    name: "compute_route", description: "Calculate a driving route through an origin, ordered waypoints, and destination using verified coordinates.",
    inputSchema: computeRouteRequestSchema, outputSchema: routeSchema,
    async execute(input: RouteInput, context: ToolContext) { return routeService.compute(input, context.signal); },
  },
  estimate_stop_duration: {
    name: "estimate_stop_duration", description: "Return a clearly labelled estimate for time spent at a stop. Use an explicit user duration when supplied.",
    inputSchema: estimateInput, outputSchema: estimateOutput,
    async execute(input: EstimateInput) {
      const category = input.category.toLocaleLowerCase();
      const fallback = /gas|fuel|petrol/.test(category) ? 10 : /coffee|cafe|café/.test(category) ? 20 : /restaurant|diner/.test(category) ? 60 : 30;
      return { estimatedMinutes: input.requestedMinutes ?? fallback, isEstimate: input.requestedMinutes === null, basis: input.requestedMinutes === null ? `Generic ${input.category} estimate` : "User-requested duration" };
    },
  },
  get_trip: {
    name: "get_trip", description: "Retrieve one saved trip owned by the authenticated user.",
    inputSchema: z.object({ tripId: tripIdSchema }), outputSchema: z.object({ trip: savedTripSchema }),
    async execute(input: { tripId: string }, context: ToolContext) { return { trip: await tripsService.get(context.userId, input.tripId) }; },
  },
  list_trips: {
    name: "list_trips", description: "List recent saved trips owned by the authenticated user.",
    inputSchema: listInput, outputSchema: z.object({ trips: z.array(savedTripSchema) }),
    async execute(input: { limit: number }, context: ToolContext) { return { trips: (await tripsService.list(context.userId)).slice(0, input.limit) }; },
  },
  save_trip: {
    name: "save_trip", description: "Persist a trip only after an application-verified explicit proposal confirmation. The model is never authorized to call this tool.",
    inputSchema: createTripSchema, outputSchema: z.object({ trip: savedTripSchema, created: z.boolean() }),
    async execute(input: CreateTripInput, context: ToolContext) {
      if (!context.canPersist) throw new UnauthorizedToolError();
      return tripsService.create(context.userId, input);
    },
  },
};

export type ToolName = keyof typeof definitions;
export class UnauthorizedToolError extends Error {}

export class ToolRegistry {
  readonly definitions = definitions;

  async execute(name: string, rawInput: unknown, context: ToolContext): Promise<ToolResult<unknown>> {
    const definition = this.definitions[name as ToolName] as ToolDefinition<unknown, unknown> | undefined;
    if (!Object.hasOwn(this.definitions, name) || !definition) return { success: false, error: { code: "unauthorized", message: "Tool is not allowlisted", retryable: false } };
    const input = definition.inputSchema.safeParse(rawInput);
    if (!input.success) return { success: false, error: { code: "invalid_arguments", message: "Tool arguments are invalid", retryable: false } };
    try {
      context.signal?.throwIfAborted();
      const output = await definition.execute(input.data, context);
      context.signal?.throwIfAborted();
      const parsed = definition.outputSchema.safeParse(output);
      if (!parsed.success) throw new Error("Invalid tool output");
      return { success: true, data: parsed.data };
    } catch (error) {
      if (error instanceof UnauthorizedToolError) return { success: false, error: { code: "unauthorized", message: "Explicit confirmation is required", retryable: false } };
      context.signal?.throwIfAborted();
      if (error instanceof TripNotFoundError) return { success: false, error: { code: "not_found", message: "Trip not found", retryable: false } };
      if (error instanceof PlaceProviderTimeoutError || error instanceof RoutingProviderTimeoutError) return { success: false, error: { code: "timeout", message: "Tool execution timed out", retryable: true } };
      return { success: false, error: { code: "unavailable", message: "Tool execution failed", retryable: true } };
    }
  }
}

export const toolRegistry = new ToolRegistry();
export type { ComputedRoute, LocationResult };
