import { z } from "zod";

const finiteNumber = z.number().finite();
const stopSchema = z.object({
  type: z.enum(["ORIGIN", "WAYPOINT", "DESTINATION"]),
  name: z.string().trim().min(1).max(300),
  address: z.string().trim().min(1).max(500).optional(),
  latitude: finiteNumber.min(-90).max(90),
  longitude: finiteNumber.min(-180).max(180),
  providerPlaceId: z.string().trim().min(1).max(500).optional(),
  estimatedDurationSeconds: finiteNumber.int().nonnegative(),
});

export const createTripSchema = z
  .object({
    confirmationKey: z.string().uuid(),
    totalDistanceMeters: finiteNumber.int().nonnegative(),
    estimatedDurationSeconds: finiteNumber.int().nonnegative(),
    stops: z.array(stopSchema).min(2).max(10),
    arrivalDeadline: z.string().datetime().optional(),
    constraints: z.unknown().optional(),
  })
  .superRefine((value, context) => {
    if (value.stops[0]?.type !== "ORIGIN") {
      context.addIssue({ code: "custom", path: ["stops", 0, "type"], message: "First stop must be origin" });
    }
    if (value.stops.at(-1)?.type !== "DESTINATION") {
      context.addIssue({ code: "custom", path: ["stops", value.stops.length - 1, "type"], message: "Last stop must be destination" });
    }
    value.stops.slice(1, -1).forEach((stop, index) => {
      if (stop.type !== "WAYPOINT") {
        context.addIssue({ code: "custom", path: ["stops", index + 1, "type"], message: "Intermediate stops must be waypoints" });
      }
    });
  });

export const tripIdSchema = z.string().uuid();
export const updateTripSchema = z
  .object({
    status: z.enum(["PLANNED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]).optional(),
    visitedStopPosition: z.number().int().positive().optional(),
  })
  .refine(
    (value) => value.status !== undefined || value.visitedStopPosition !== undefined,
    { message: "A status or visited stop is required" },
  )
  .refine(
    (value) => value.visitedStopPosition === undefined || value.status === undefined,
    { message: "Update either the status or a visited stop" },
  );
