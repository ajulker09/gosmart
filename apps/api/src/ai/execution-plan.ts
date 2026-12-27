import { z } from "zod";
import type { StructuredTripIntent } from "./ai.schemas.js";

export const planToolSchema = z.enum([
  "geocode_place",
  "search_nearby_places",
  "compute_route",
  "estimate_stop_duration",
  "evaluate_constraints",
  "compare_alternatives",
]);

export const executionPlanStepSchema = z.object({
  id: z.string().min(1).max(40),
  tool: planToolSchema,
  purpose: z.string().min(1).max(240),
  dependsOn: z.array(z.string().min(1).max(40)).max(12),
  arguments: z.object({
    query: z.string().min(1).max(300).nullable(),
    field: z.enum(["origin", "destination", "waypoint"]).nullable(),
    waypointIndex: z.number().int().min(0).max(9).nullable(),
    limit: z.number().int().min(1).max(5).nullable(),
    proximityFrom: z.enum(["none", "current_location", "origin", "destination", "route_sample"]).nullable(),
    searchMode: z.enum(["nearby", "along_route"]).nullable(),
    includeWaypoints: z.boolean().nullable(),
    placeName: z.string().min(1).max(300).nullable(),
    category: z.string().min(1).max(100).nullable(),
    requestedMinutes: z.number().int().min(0).max(1_440).nullable(),
  }),
});

export const executionPlanSchema = z.object({
  objective: z.enum(["propose_route", "search_nearby", "search_along_route", "resolve_locations", "resolve_conflict"]),
  rationale: z.string().min(1).max(500),
  clarificationRequired: z.boolean(),
  selectionAuthority: z.enum([
    "ask_user",
    "proceed_explicit",
    "proceed_delegated",
    "proceed_criteria",
    "proceed_along_route",
  ]),
  steps: z.array(executionPlanStepSchema).min(1).max(12),
});

export type PlanTool = z.infer<typeof planToolSchema>;
export type ExecutionPlanStep = z.infer<typeof executionPlanStepSchema>;
export type ExecutionPlan = z.infer<typeof executionPlanSchema>;

export interface PlanValidationIssue {
  stepId: string | null;
  message: string;
}

export interface ValidatedExecutionPlan {
  plan: ExecutionPlan;
  orderedSteps: ExecutionPlanStep[];
}

const ALLOWED_TOOLS = new Set<string>(planToolSchema.options);

export interface PlanLocationHint {
  field: string;
  query?: string;
  selected?: { name?: string | null; label?: string; addressLine1?: string | null } | null;
  candidates?: Array<{ location?: { name?: string | null; label?: string; addressLine1?: string | null } }>;
}

function tripQueries(intent: StructuredTripIntent): string[] {
  return [
    intent.origin?.text,
    intent.destination?.text,
    ...intent.waypoints.map((waypoint) => waypoint.location.text),
  ].filter((value): value is string => Boolean(value));
}

function textsRelate(left: string, right: string): boolean {
  const first = left.trim().toLocaleLowerCase();
  const second = right.trim().toLocaleLowerCase();
  return Boolean(first) && Boolean(second) && (
    first === second || first.includes(second) || second.includes(first)
  );
}

function locationHintTexts(location: PlanLocationHint): string[] {
  const texts = [
    location.query,
    location.selected?.name ?? undefined,
    location.selected?.label,
    location.selected?.addressLine1 ?? undefined,
    ...(location.candidates ?? []).flatMap((candidate) => [
      candidate.location?.name ?? undefined,
      candidate.location?.label,
      candidate.location?.addressLine1 ?? undefined,
    ]),
  ];
  return texts.filter((value): value is string => Boolean(value));
}

function queryRelatesToTrip(
  query: string,
  intent: StructuredTripIntent,
  field: "origin" | "destination" | "waypoint" | null,
  locations: PlanLocationHint[],
): boolean {
  if (tripQueries(intent).some((tripQuery) => textsRelate(query, tripQuery))) {
    return true;
  }
  return locations.some((location) => {
    if (field === "origin" || field === "destination") {
      if (location.field !== field) return false;
    } else if (field === "waypoint" && !location.field.startsWith("waypoint:")) {
      return false;
    }
    return locationHintTexts(location).some((hint) => textsRelate(query, hint));
  });
}

export function requireExecutionPlan(value: unknown): ExecutionPlan {
  return executionPlanSchema.parse(value);
}

export function validateExecutionPlan(
  plan: ExecutionPlan,
  intent: StructuredTripIntent,
  locations: PlanLocationHint[] = [],
): { ok: true; value: ValidatedExecutionPlan } | { ok: false; issues: PlanValidationIssue[] } {
  const issues: PlanValidationIssue[] = [];
  plan = structuredClone(plan);
  for (const step of plan.steps) {
    const args = step.arguments;
    if (args.field !== "waypoint" || !args.query ||
        !["geocode_place", "search_nearby_places"].includes(step.tool)) continue;
    const matches = intent.waypoints.flatMap((waypoint, index) =>
      textsRelate(args.query!, waypoint.location.text) ? [index] : []);
    if (matches.length === 1) args.waypointIndex = matches[0]!;
    else if (!matches.includes(args.waypointIndex ?? -1)) {
      issues.push({ stepId: step.id, message: "Identify the requested stop by its exact query and zero-based index." });
    }
  }
  const ids = new Set<string>();

  for (const step of plan.steps) {
    if (ids.has(step.id)) {
      issues.push({ stepId: step.id, message: "Step identifiers must be unique." });
    }
    ids.add(step.id);
    if (!ALLOWED_TOOLS.has(step.tool)) {
      issues.push({ stepId: step.id, message: "Tool is not allowlisted for planning." });
    }
    if (step.dependsOn.includes(step.id)) {
      issues.push({ stepId: step.id, message: "A step cannot depend on itself." });
    }
    if (step.tool === "geocode_place") {
      if (!step.arguments.query || !step.arguments.field) {
        issues.push({ stepId: step.id, message: "Geocoding requires a query and trip field." });
      } else if (
        step.arguments.field !== "waypoint" &&
        !queryRelatesToTrip(step.arguments.query, intent, step.arguments.field, locations)
      ) {
        issues.push({ stepId: step.id, message: "Geocoding query must relate to the current trip." });
      }
    }
    if (step.tool === "search_nearby_places") {
      if ((!step.arguments.query && !step.arguments.category) || !step.arguments.proximityFrom || step.arguments.proximityFrom === "none") {
        issues.push({ stepId: step.id, message: "Nearby search requires a query and a verified proximity source." });
      }
    }
    if (step.tool === "estimate_stop_duration") {
      const fallback = intent.waypoints[step.arguments.waypointIndex ?? 0]?.location.text
        ?? intent.waypoints[0]?.location.text
        ?? null;
      if (!(step.arguments.placeName || fallback) || !(step.arguments.category || fallback)) {
        issues.push({ stepId: step.id, message: "Stop-duration estimates require a place name and category." });
      }
    }
  }

  for (const step of plan.steps) {
    for (const dependency of step.dependsOn) {
      if (!ids.has(dependency)) {
        issues.push({ stepId: step.id, message: `Unknown dependency "${dependency}".` });
      }
    }
  }

  if (
    plan.objective === "propose_route" &&
    !plan.clarificationRequired &&
    plan.selectionAuthority !== "ask_user" &&
    !plan.steps.some((step) => step.tool === "compute_route")
  ) {
    issues.push({ stepId: null, message: "A route proposal plan must include compute_route." });
  }
  if (plan.clarificationRequired && plan.selectionAuthority !== "ask_user") {
    issues.push({ stepId: null, message: "A clarification plan must leave selection to the user." });
  }
  if (
    plan.objective === "search_along_route" &&
    (!plan.steps.some((step) => step.tool === "compute_route") ||
      !plan.steps.some((step) => step.tool === "search_nearby_places"))
  ) {
    issues.push({ stepId: null, message: "Along-route search requires a route and a nearby search." });
  }
  if (!plan.clarificationRequired && plan.selectionAuthority !== "ask_user") {
    intent.waypoints.forEach((waypoint, index) => {
      const resolved = locations.some((location) => location.field === `waypoint:${index}` && location.selected);
      const planned = plan.steps.some((step) =>
        (step.tool === "geocode_place" && step.arguments.field === "waypoint" && (step.arguments.waypointIndex ?? 0) === index) ||
        (step.tool === "search_nearby_places" && (
          step.arguments.query === waypoint.location.text ||
          step.arguments.category === waypoint.location.text ||
          (step.arguments.field === "waypoint" && step.arguments.waypointIndex === index)
        )),
      );
      if (!resolved && !planned) {
        issues.push({
          stepId: null,
          message: `Required stop "${waypoint.location.text}" must be resolved before proposing a route.`,
        });
      }
    });
  }

  for (const field of ["origin", "destination"] as const) {
    const location = intent[field];
    const resolved = locations.some(item => item.field === field && item.selected);
    if (!location || resolved || plan.clarificationRequired) continue;
    if (!plan.steps.some(step =>
      (step.arguments.field === field && (step.tool === "geocode_place" || step.tool === "search_nearby_places")) ||
      (field === "destination" && step.tool === "search_nearby_places" && !step.arguments.field &&
        step.arguments.searchMode === "nearby" && step.arguments.query === location.text))) {
      issues.push({ stepId: null, message: "Resolve the " + field + " before routing." });
    }
  }

  const orderedSteps = topologicalSort(plan.steps);
  if (orderedSteps) {
    let hasRoute = false;
    const known = new Set(locations.filter(location => location.selected).map(location => location.field));
    for (const step of orderedSteps) {
      const args = step.arguments;
      if (args.proximityFrom === "route_sample" && !hasRoute) {
        issues.push({ stepId: step.id, message: "A route sample requires a preceding baseline route." });
      }
      if (step.tool === "compute_route") {
        if (!known.has("origin") || !known.has("destination")) {
          issues.push({ stepId: step.id, message: "Route after resolving both endpoints." });
        }
        if (args.includeWaypoints !== false && intent.waypoints.some((_, i) => !known.has(`waypoint:${i}`))) {
          issues.push({ stepId: step.id, message: "Final route must follow all stop resolutions." });
        }
        hasRoute = true;
      }
      if (step.tool === "geocode_place" || step.tool === "search_nearby_places") {
        if (args.field === "waypoint") known.add(`waypoint:${args.waypointIndex ?? 0}`);
        else if (args.field) known.add(args.field);
        else if (args.searchMode === "along_route") {
          const index = intent.waypoints.findIndex(w => w.location.text === args.query);
          if (index >= 0) known.add(`waypoint:${index}`);
        } else known.add("destination");
      }
    }
  }
  if (!orderedSteps) {
    issues.push({ stepId: null, message: "Plan dependencies contain a cycle." });
  }

  if (issues.length > 0 || !orderedSteps) {
    return { ok: false, issues };
  }
  return { ok: true, value: { plan, orderedSteps } };
}

function topologicalSort(steps: ExecutionPlanStep[]): ExecutionPlanStep[] | null {
  const remaining = new Map(steps.map((step) => [step.id, step]));
  const ordered: ExecutionPlanStep[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter((step) =>
      step.dependsOn.every((dependency) => ordered.some((item) => item.id === dependency)),
    );
    if (ready.length === 0) return null;
    for (const step of ready) {
      remaining.delete(step.id);
      ordered.push(step);
    }
  }
  return ordered;
}
