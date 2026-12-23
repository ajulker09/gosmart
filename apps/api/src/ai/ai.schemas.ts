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

const locationChangeSchema = z.object({
  operation: z.enum(["preserve", "set", "clear"]),
  location: tripLocationSchema.nullable(),
});

const waypointChangeSchema = z.object({
  operation: z.enum(["add", "remove", "replace", "clear_all"]),
  matchText: z.string().min(1).max(300).nullable(),
  position: z.number().int().min(1).max(10).nullable(),
  waypoint: tripWaypointSchema.nullable(),
});

const stopDurationChangeSchema = z.object({
  operation: z.enum(["set", "remove"]),
  waypointText: z.string().min(1).max(300),
  durationMinutes: z.number().int().min(0).max(10_080).nullable(),
});

export const preferenceCategorySchema = z.enum([
  "arrival_deadline",
  "budget",
  "maximum_detour",
  "accessibility",
  "route_preference",
  "other",
  "departure_time",
  "maximum_duration",
  "fuel",
  "opening_hours",
]);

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
});

const constraintChangeSchema = z.object({
  operation: z.enum(["set", "add", "remove", "clear", "relax"]),
  type: constraintTypeSchema,
  strength: constraintStrengthSchema.nullable(),
  wording: z.string().min(1).max(500).nullable(),
  target: z.string().min(1).max(300).nullable(),
  timestamp: z.string().min(1).max(40).nullable(),
  durationSeconds: z.number().int().min(0).max(604_800).nullable(),
  distanceMeters: z.number().int().min(0).max(10_000_000).nullable(),
  amount: z.number().nonnegative().max(1_000_000).nullable(),
  currency: z.string().length(3).nullable(),
  rangeMeters: z.number().int().min(0).max(2_000_000).nullable(),
});

const preferenceChangeSchema = z.object({
  category: preferenceCategorySchema,
  operation: z.enum(["set", "add", "remove", "clear"]),
  value: z.string().min(1).max(500).nullable(),
  strength: constraintStrengthSchema.nullable(),
  target: z.string().min(1).max(300).nullable(),
});

export const tripIssueSchema = z.object({
  kind: z.enum(["missing", "ambiguous"]),
  field: z.string().min(1).max(100),
  detail: z.string().min(1).max(500),
});

export const candidateSelectionSchema = z.object({
  field: z.enum(["origin", "destination", "waypoint"]).nullable(),
  strategy: z.enum(["choose", "delegate", "closest"]).nullable(),
  candidateNumber: z.number().int().min(1).max(10).nullable(),
  selectionText: z.string().min(1).max(300).nullable(),
});

export const placeSearchSchema = z.object({
  query: z.string().min(1).max(200),
  mode: z.enum(["nearby", "along_route"]),
  role: z.enum(["destination", "waypoint"]),
});

export const locationResolutionKindSchema = z.enum([
  "explicit",
  "ambiguous",
  "unspecified_preference",
  "delegated",
  "selection_criteria",
  "clarification_response",
]);

export const selectionCriteriaSchema = z.enum([
  "nearest",
  "fastest",
  "cheapest",
  "highest_rated",
  "along_route",
  "other",
]);

export const locationResolutionSchema = z.object({
  field: z.enum(["origin", "destination", "waypoint"]),
  kind: locationResolutionKindSchema,
  criteria: selectionCriteriaSchema.nullable(),
  waypointIndex: z.number().int().min(0).max(9).nullable(),
});

export const storedLocationSelectionSchema = z.object({
  kind: locationResolutionKindSchema,
  criteria: selectionCriteriaSchema.nullable(),
});

export const intentExtractionSchema = z.object({
  intent: userIntentSchema,
  startsNewTrip: z.boolean(),
  originChange: locationChangeSchema,
  destinationChange: locationChangeSchema,
  waypointChanges: z.array(waypointChangeSchema).max(20),
  stopDurationChanges: z.array(stopDurationChangeSchema).max(20),
  preferenceChanges: z.array(preferenceChangeSchema).max(30),
  constraintChanges: z.array(constraintChangeSchema).max(30),
  allowReorderChange: z.boolean().nullable(),
  missingOrAmbiguous: z.array(tripIssueSchema).max(20),
  clarificationQuestion: z.string().min(1).max(500).nullable(),
  assistantMessage: z.string().min(1).max(1_000),
  originUsesCurrentLocation: z.boolean(),
  answersPendingClarification: z.boolean(),
  candidateSelection: candidateSelectionSchema.nullable(),
  placeSearch: placeSearchSchema.nullable(),
  locationResolutions: z.array(locationResolutionSchema).max(12),
  clarificationNeeded: z.boolean(),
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
  missingOrAmbiguous: z.array(tripIssueSchema).max(20),
  destinationSelection: storedLocationSelectionSchema.nullable(),
  waypointSelections: z.array(storedLocationSelectionSchema.nullable()).max(10),
});

export type UserIntent = z.infer<typeof userIntentSchema>;
export type IntentExtraction = z.infer<typeof intentExtractionSchema>;
export type StructuredTripIntent = z.infer<typeof structuredTripIntentSchema>;
export type TripIssue = z.infer<typeof tripIssueSchema>;
export type TripPreference = z.infer<typeof tripPreferenceSchema>;
export type ConstraintType = z.infer<typeof constraintTypeSchema>;
export type StructuredConstraint = z.infer<typeof structuredConstraintSchema>;
export type ConstraintChange = z.infer<typeof constraintChangeSchema>;
export type CandidateSelection = z.infer<typeof candidateSelectionSchema>;
export type PlaceSearch = z.infer<typeof placeSearchSchema>;
export type LocationResolution = z.infer<typeof locationResolutionSchema>;
export type StoredLocationSelection = z.infer<typeof storedLocationSelectionSchema>;
export type LocationResolutionKind = z.infer<typeof locationResolutionKindSchema>;
export type SelectionCriteria = z.infer<typeof selectionCriteriaSchema>;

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
    missingOrAmbiguous: [],
    destinationSelection: null,
    waypointSelections: [],
  };
}
