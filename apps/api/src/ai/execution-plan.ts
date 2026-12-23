import { z } from "zod";
import type { StructuredTripIntent } from "./ai.schemas.js";

export const planToolSchema = z.enum([
  "geocode_place",
  "search_nearby_places",
  "compute_route",
  "estimate_stop_duration",
]);

export const executionPlanStepSchema = z.object({
  id: z.string().min(1).max(40),
  tool: planToolSchema,
  purpose: z.string().min(1).max(240),
  dependsOn: z.array(z.string().min(1).max(40)).max(8),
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
  objective: z.enum(["propose_route", "search_nearby", "search_along_route", "resolve_locations"]),
  rationale: z.string().min(1).max(500),
  clarificationRequired: z.boolean(),
  selectionAuthority: z.enum([
    "ask_user",
    "proceed_explicit",
    "proceed_delegated",
    "proceed_criteria",
    "proceed_along_route",
  ]),
  steps: z.array(executionPlanStepSchema).min(1).max(8),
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

function tripQueries(intent: StructuredTripIntent): string[] {
  return [
    intent.origin?.text,
    intent.destination?.text,
    ...intent.waypoints.map((waypoint) => waypoint.location.text),
  ].filter((value): value is string => Boolean(value));
}

function queryRelatesToTrip(query: string, intent: StructuredTripIntent): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  return tripQueries(intent).some((tripQuery) => {
    const expected = tripQuery.trim().toLocaleLowerCase();
    return normalized === expected || normalized.includes(expected) || expected.includes(normalized);
  });
}

export function requireExecutionPlan(value: unknown): ExecutionPlan {
  return executionPlanSchema.parse(value);
}

export function validateExecutionPlan(
  plan: ExecutionPlan,
  intent: StructuredTripIntent,
): { ok: true; value: ValidatedExecutionPlan } | { ok: false; issues: PlanValidationIssue[] } {
  const issues: PlanValidationIssue[] = [];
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
      } else if (!queryRelatesToTrip(step.arguments.query, intent) && step.arguments.field !== "waypoint") {
        issues.push({ stepId: step.id, message: "Geocoding query must relate to the current trip." });
      }
    }
    if (step.tool === "search_nearby_places") {
      if ((!step.arguments.query && !step.arguments.category) || !step.arguments.proximityFrom || step.arguments.proximityFrom === "none") {
        issues.push({ stepId: step.id, message: "Nearby search requires a query and a verified proximity source." });
      }
    }
    if (step.tool === "estimate_stop_duration" && (!step.arguments.placeName || !step.arguments.category)) {
      issues.push({ stepId: step.id, message: "Stop-duration estimates require a place name and category." });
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

  const orderedSteps = topologicalSort(plan.steps);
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
