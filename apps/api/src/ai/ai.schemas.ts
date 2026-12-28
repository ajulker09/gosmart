import { z } from "zod";

export const userIntentSchema = z.enum([
  "plan_trip",
  "modify_trip",
  "general_conversation",
  "clarification",
  "unsupported_request",
]);

export const constraintStrengthSchema = z.enum(["hard", "soft"]);

export const tripLocationSchema = z.object({
  text: z.string().min(1).max(300),
  strength: constraintStrengthSchema,
});

export const tripWaypointSchema = z.object({
  location: tripLocationSchema,
  stopDurationMinutes: z.number().int().min(0).max(10_080).nullable(),
});

export const constraintTypeSchema = z.enum([
  "arrival_deadline",
  "departure_time",
  "maximum_duration",
  "maximum_detour_distance",
  "maximum_detour_duration",
  "maximum_total_detour_duration",
  "maximum_budget",
  "required_stop",
  "required_stop_order",
  "required_stop_duration",
  "accessibility",
  "fuel_required",
  "fuel_range",
  "opening_hours",
  "minimize_driving_time",
  "minimize_distance",
  "minimize_detours",
  "prefer_business",
  "prefer_category",
  "prefer_lower_cost",
  "prefer_convenient_stop",
  "prefer_stop_duration",
  "prefer_accessibility",
]);

export const structuredConstraintSchema = z.object({
  id: z.string().min(1).max(80),
  type: constraintTypeSchema,
  strength: constraintStrengthSchema,
  wording: z.string().min(1).max(500),
  target: z.string().min(1).max(300).nullable(),
  timestamp: z.string().min(1).max(40).nullable(),
  durationSeconds: z.number().int().min(0).max(604_800).nullable(),
  distanceMeters: z.number().int().min(0).max(10_000_000).nullable(),
  amount: z.number().nonnegative().max(1_000_000).nullable(),
  currency: z.string().length(3).nullable(),
  rangeMeters: z.number().int().min(0).max(2_000_000).nullable(),
  /** Instant the requirement was set, used to anchor clock-time wording. */
  setAt: z.iso.datetime().optional(),
});

export const candidateSelectionSchema = z.object({
  field: z.enum(["origin", "destination", "waypoint"]).nullable(),
  strategy: z.enum(["choose", "delegate", "closest"]).nullable(),
  candidateNumber: z.number().int().min(1).max(10).nullable(),
  selectionText: z.string().min(1).max(300).nullable(),
});

export const tripPreferenceSchema = z.object({
  value: z.string().min(1).max(500),
  strength: constraintStrengthSchema,
  target: z.string().min(1).max(300).nullable(),
});

export const structuredTripIntentSchema = z.object({
  origin: tripLocationSchema.nullable(),
  destination: tripLocationSchema.nullable(),
  waypoints: z.array(tripWaypointSchema).max(10),
  arrivalDeadline: tripPreferenceSchema.nullable(),
  budget: tripPreferenceSchema.nullable(),
  maximumDetour: tripPreferenceSchema.nullable(),
  departureTime: tripPreferenceSchema.nullable(),
  maximumDuration: tripPreferenceSchema.nullable(),
  fuelRequirements: z.array(tripPreferenceSchema).max(10),
  openingHoursRequirements: z.array(tripPreferenceSchema).max(10),
  accessibilityRequirements: z.array(tripPreferenceSchema).max(20),
  routePreferences: z.array(tripPreferenceSchema).max(20),
  otherPreferences: z.array(tripPreferenceSchema).max(20),
  allowReorder: z.boolean(),
  constraints: z.array(structuredConstraintSchema).max(40),
});

export type UserIntent = z.infer<typeof userIntentSchema>;
export type StructuredTripIntent = z.infer<typeof structuredTripIntentSchema>;
export type TripPreference = z.infer<typeof tripPreferenceSchema>;
export type ConstraintType = z.infer<typeof constraintTypeSchema>;
export type StructuredConstraint = z.infer<typeof structuredConstraintSchema>;
export type CandidateSelection = z.infer<typeof candidateSelectionSchema>;

export function createEmptyTripIntent(): StructuredTripIntent {
  return {
    origin: null,
    destination: null,
    waypoints: [],
    arrivalDeadline: null,
    budget: null,
    maximumDetour: null,
    departureTime: null,
    maximumDuration: null,
    fuelRequirements: [],
    openingHoursRequirements: [],
    accessibilityRequirements: [],
    routePreferences: [],
    otherPreferences: [],
    allowReorder: false,
    constraints: [],
  };
}
