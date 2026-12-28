import { z } from "zod";

const finiteNumber = z.number().finite();
export const routeCoordinateSchema = z.object({
  latitude: finiteNumber.min(-90).max(90),
  longitude: finiteNumber.min(-180).max(180),
});

export const computeRouteRequestSchema = z.object({
  origin: routeCoordinateSchema,
  forwardVia: routeCoordinateSchema.optional(),
  destination: routeCoordinateSchema,
  waypoints: z.array(routeCoordinateSchema).max(8).default([]),
});

const providerCoordinateSchema = z
  .array(finiteNumber)
  .min(2)
  .transform((coordinate) => [coordinate[0]!, coordinate[1]!] as number[]);

const providerInstructionSchema = z.object({
  text: z.string().trim().min(1),
});

const providerStepSchema = z.object({
  distance: finiteNumber.nonnegative(),
  time: finiteNumber.nonnegative(),
  instruction: providerInstructionSchema.optional(),
});

const providerLegSchema = z.object({
  distance: finiteNumber.nonnegative(),
  time: finiteNumber.nonnegative(),
  steps: z.array(providerStepSchema),
});

export const geoapifyRouteResponseSchema = z.object({
  type: z.literal("FeatureCollection"),
  features: z.array(
    z.object({
      type: z.literal("Feature"),
      geometry: z.object({
        type: z.literal("MultiLineString"),
        coordinates: z.array(z.array(providerCoordinateSchema).min(2)).min(1),
      }),
      properties: z.object({
        distance: finiteNumber.nonnegative(),
        time: finiteNumber.nonnegative(),
        legs: z.array(providerLegSchema).min(1),
      }),
    }),
  ),
});
