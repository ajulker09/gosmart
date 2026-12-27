import type { RequestBudget } from "./budget.js";
import type { LocationResult, TripProposal } from "@gosmart/shared";
import type { IntentExtraction, StructuredTripIntent } from "./ai.schemas.js";
import { aiService, summarizeLocations, type TokenUsage } from "./ai.service.js";
import type { ConversationState, CurrentLocationStatus } from "./conversation.store.js";
import {
  validateExecutionPlan,
  type ExecutionPlan,
} from "./execution-plan.js";
import { executeValidatedPlan, type PlanFailure } from "./plan-executor.js";
import { clarificationForCandidates } from "./location-resolution.js";
import { planRequiresClarification, selectionDecision } from "./clarification-policy.js";
import {
  displayName,
  resolvedFromCandidate,
  type PendingClarification,
  type ResolvedLocation,
  type StoredCandidate,
} from "./location-resolution.js";
import {
  PLANNING_DEADLINE_MS,
  PlanningLimitError,
  PlanningTimeoutError,
  buildProposal,
  findLocation,
  gpsLocation,
  hasExplicitOrigin,
  inferPlaceSearch,
  isStale,
  labelCurrentLocation,
  originNeedsCurrentLocation,
  pending,
  tripFields,
  upsertLocation,
  type PlannerTrace,
  type ToolRuntime,
} from "./trip-planner.js";
import {
  applyEvaluationToProposal,
  evaluateTripProposal,
  hasConstraintWork,
} from "./constraint-planning.js";
import { normalizeTripConstraints } from "./constraint-normalize.js";
import { getClock } from "./clock.js";

const MAX_REPLAN_ATTEMPTS = 2;

export interface ToolTrace {
  tool: string;
  arguments: unknown;
  result: PlannerTrace["result"];
  durationMs: number;
  reused?: boolean;
}

export interface OrchestrationResult {
  alternatives?: TripProposal[];
  proposal: TripProposal | null;
  clarificationQuestion: string | null;
  explanation: string;
  plan: Array<{ tool: string; arguments: unknown }>;
  traces: ToolTrace[];
  usage: TokenUsage;
  locationRequest: { purpose: "origin" } | null;
  locations: ConversationState["locations"];
  pendingClarification: ConversationState["pendingClarification"];
  currentLocation: LocationResult | null;
  currentLocationStatus: CurrentLocationStatus;
  currentLocationCapturedAt: string | null;
  toolCache: ConversationState["toolCache"];
  lastClarificationKey: string | null;
  assumptions: string[];
  llmPlan: ExecutionPlan | null;
  replanAttempts: number;
  constraintDiagnostics: Record<string, unknown> | null;
  planFailures: PlanFailure[];
}

export interface OrchestrationRequest {
  budget?: RequestBudget | undefined;
  checkpoint?: (locations: ResolvedLocation[], cache: ConversationState["toolCache"], plan: ExecutionPlan) => void;
  initialPlan?: ExecutionPlan | null | undefined;
  userId: string;
  message: string;
  tripIntent: StructuredTripIntent;
  extraction: IntentExtraction;
  state: ConversationState;
  currentLocation: LocationResult | null;
  currentLocationCapturedAt: string | null;
  locationStatus: CurrentLocationStatus | null;
}

type CreatePlan = typeof aiService.generateExecutionPlan;

function emptyUsage(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
}

function addUsage(total: TokenUsage, next: TokenUsage): TokenUsage {
  return {
    inputTokens: total.inputTokens + next.inputTokens,
    outputTokens: total.outputTokens + next.outputTokens,
    totalTokens: total.totalTokens + next.totalTokens,
  };
}

function resultFromState(
  runtime: ToolRuntime,
  extras: Omit<OrchestrationResult, "plan" | "traces" | "toolCache" | "constraintDiagnostics" | "planFailures"> & {
    constraintDiagnostics?: Record<string, unknown> | null;
    planFailures?: PlanFailure[];
  },
): OrchestrationResult {
  return {
    ...extras,
    constraintDiagnostics: extras.constraintDiagnostics ?? null,
    planFailures: extras.planFailures ?? [],
    plan: runtime.plan,
    traces: runtime.traces,
    toolCache: runtime.cache,
  };
}

export class AgentOrchestrator {
  constructor(private readonly createPlan: CreatePlan = (request) => aiService.generateExecutionPlan(request)) {}

  async run(request: OrchestrationRequest): Promise<OrchestrationResult> {
    const runtime: ToolRuntime = {
      budget: request.budget,
      userId: request.userId,
      deadline: Date.now() + PLANNING_DEADLINE_MS,
      traces: [],
      plan: [],
      cache: [...request.state.toolCache],
      failedCalls: new Map(),
      newCalls: 0,
      reusedCalls: 0,
    };
    let usage = emptyUsage();
    let locations = request.state.locations.filter((location) => {
      const matchesIntent = tripFields(request.tripIntent).some(
        (field) => field.field === location.field && field.query === location.query,
      );
      const keepsGpsOrigin = location.field === "origin" && location.selected?.resultType === "gps";
      return matchesIntent || keepsGpsOrigin;
    });
    let currentLocation = request.state.currentLocation;
    let currentLocationStatus = request.state.currentLocationStatus;
    let currentLocationCapturedAt = request.state.currentLocationCapturedAt;
    let pendingClarification = request.state.pendingClarification;

    if (request.currentLocation) {
      request.budget?.progress("locations");
      const gps = gpsLocation(request.currentLocation);
      currentLocation = currentLocation?.latitude === gps.latitude && currentLocation.longitude === gps.longitude
        ? currentLocation
        : await labelCurrentLocation(gps, request.budget?.signal);
      currentLocationStatus = "resolved";
      currentLocationCapturedAt = request.currentLocationCapturedAt ?? new Date().toISOString();
    } else if (request.locationStatus && request.locationStatus !== "resolved" && request.locationStatus !== "unknown") {
      currentLocationStatus = request.locationStatus;
    }

    const explicitOrigin = hasExplicitOrigin(request.tripIntent, request.extraction);
    const needsCurrentLocation = !explicitOrigin && originNeedsCurrentLocation(request.tripIntent, request.extraction);
    if (needsCurrentLocation) {
      if (currentLocation && isStale(currentLocationCapturedAt) && currentLocationStatus === "resolved") {
        currentLocationStatus = "stale";
      }
      if (!currentLocation || currentLocationStatus === "stale") {
        if (currentLocationStatus === "denied" || currentLocationStatus === "unavailable" || currentLocationStatus === "timeout") {
          const question = "I couldn't access your current location. Where should I start?";
          pendingClarification = pending("missing_origin", "origin", question, pendingClarification);
          return resultFromState(runtime, {
            proposal: null,
            clarificationQuestion: question,
            explanation: question,
            usage,
            locationRequest: null,
            locations,
            pendingClarification,
            currentLocation,
            currentLocationStatus,
            currentLocationCapturedAt,
            lastClarificationKey: pendingClarification.key,
            assumptions: [],
            llmPlan: null,
            replanAttempts: 0,
            constraintDiagnostics: null,
          });
        }
        const question = "I need your current location to start from where you are.";
        pendingClarification = pending("current_location", "origin", question, pendingClarification);
        return resultFromState(runtime, {
          proposal: null,
          clarificationQuestion: null,
          explanation: question,
          usage,
          locationRequest: { purpose: "origin" },
          locations,
          pendingClarification,
          currentLocation,
          currentLocationStatus: "requested",
          currentLocationCapturedAt,
          lastClarificationKey: pendingClarification.key,
          assumptions: [],
          llmPlan: null,
          replanAttempts: 0,
        });
      }
      const originCandidate: StoredCandidate = {
        candidateId: currentLocation.id,
        rank: 1,
        location: currentLocation,
        score: 100,
        distanceMeters: 0,
      };
      locations = upsertLocation(
        locations,
        resolvedFromCandidate("origin", request.tripIntent.origin?.text ?? "current location", originCandidate, [originCandidate]),
      );
    }

    if (!request.tripIntent.destination && request.extraction.placeSearch?.role !== "destination" && !inferPlaceSearch(request.tripIntent)) {
      const question = request.extraction.clarificationQuestion ?? "Where would you like to go?";
      pendingClarification = pending("missing_destination", "destination", question, pendingClarification);
      return resultFromState(runtime, {
        proposal: null,
        clarificationQuestion: question,
        explanation: question,
        usage,
        locationRequest: null,
        locations,
        pendingClarification,
        currentLocation,
        currentLocationStatus,
        currentLocationCapturedAt,
        lastClarificationKey: pendingClarification.key,
        assumptions: [],
        llmPlan: null,
        replanAttempts: 0,
      });
    }

    let previousPlan: ExecutionPlan | null = null;
    let failures: PlanFailure[] = [];
    let replanAttempts = 0;
    let lastAssumptions: string[] = [];
    let lastConstraintEvaluation: Record<string, unknown> | null = null;
    let lastConstraintProposal: TripProposal | null = null;
    let lastConstraintPlan: ExecutionPlan | null = null;
    let lastConstraintExplanation: string | null = null;
    const tripIntent = normalizeTripConstraints(
      request.tripIntent,
      getClock().now(),
      currentLocation?.timezone ?? "UTC",
    );

    while (replanAttempts <= MAX_REPLAN_ATTEMPTS) {
      if (request.budget) request.budget.replans = replanAttempts;
      const planned: Awaited<ReturnType<CreatePlan>> = replanAttempts === 0 && request.initialPlan
        ? { plan: request.initialPlan, usage: emptyUsage() }
        : await this.createPlan({
        budget: request.budget,
        message: request.message,
        tripIntent,
        extraction: request.extraction,
        locations: summarizeLocations(locations),
        currentLocationAvailable: Boolean(currentLocation),
        previousPlan,
        failures,
        constraintEvaluation: lastConstraintEvaluation,
      });
      request.budget?.remaining();
      usage = addUsage(usage, planned.usage);
      previousPlan = planned.plan;
      const validated = validateExecutionPlan(planned.plan, tripIntent, locations);
      if (!validated.ok) {
        failures = validated.issues.map((issue) => ({
          stepId: issue.stepId,
          tool: null,
          code: "invalid_plan",
          message: issue.message,
          retryable: true,
        }));
        replanAttempts += 1;
        continue;
      }

      previousPlan = validated.value.plan;
      const executed = await executeValidatedPlan({
        checkpoint: verified => request.checkpoint?.(verified, runtime.cache, validated.value.plan),
        validated: validated.value,
        runtime,
        intent: tripIntent,
        extraction: request.extraction,
        message: request.message,
        locations,
        currentLocation,
        pendingClarification,
      });
      request.budget?.remaining();
      locations = executed.locations;
      request.checkpoint?.(locations, runtime.cache, validated.value.plan);
      lastAssumptions = executed.assumptions;

      if (executed.clarification) {
        const kind = executed.clarification.status === "not_found" ? "location_not_found" : "location_choice";
        pendingClarification = pending(kind, executed.clarification.field, executed.clarification.question, pendingClarification);
        return resultFromState(runtime, {
          proposal: null,
          clarificationQuestion: executed.clarification.question,
          explanation: executed.clarification.question,
          usage,
          locationRequest: null,
          locations,
          pendingClarification,
          currentLocation,
          currentLocationStatus,
          currentLocationCapturedAt,
          lastClarificationKey: pendingClarification.key,
          assumptions: lastAssumptions,
          llmPlan: validated.value.plan,
          replanAttempts,
        });
      }

      const unresolvedField = (["destination", ...tripIntent.waypoints.map((_, index) => `waypoint:${index}` as const)] as const)
        .find((field) => {
          const stored = findLocation(locations, field);
          const decision = selectionDecision(request.extraction, tripIntent, field);
          return Boolean(stored && stored.status !== "resolved" && stored.candidates.length > 0 && decision.ask);
        });
      if (
        unresolvedField ||
        ((planned.plan.clarificationRequired || planned.plan.selectionAuthority === "ask_user" ||
          planRequiresClarification(request.extraction, tripIntent)) &&
          !selectionDecision(request.extraction, tripIntent, "destination").authorized)
      ) {
        const field = unresolvedField ?? "destination";
        const stored = findLocation(locations, field);
        if (stored && stored.candidates.length > 0 && stored.status !== "resolved") {
          const question = clarificationForCandidates(field, stored.query, stored.candidates, { offerClosest: true });
          pendingClarification = pending("location_choice", field, question, pendingClarification);
          return resultFromState(runtime, {
            proposal: null,
            clarificationQuestion: question,
            explanation: question,
            usage,
            locationRequest: null,
            locations,
            pendingClarification,
            currentLocation,
            currentLocationStatus,
            currentLocationCapturedAt,
            lastClarificationKey: pendingClarification.key,
            assumptions: lastAssumptions,
            llmPlan: validated.value.plan,
            replanAttempts,
          });
        }
        if (!findLocation(locations, "destination")?.selected && executed.failures.length === 0) {
          const question = request.extraction.clarificationQuestion ??
            "Do you have a specific place in mind, or should I find one nearby?";
          pendingClarification = pending("location_choice", "destination", question, pendingClarification);
          return resultFromState(runtime, {
            proposal: null,
            clarificationQuestion: question,
            explanation: question,
            usage,
            locationRequest: null,
            locations,
            pendingClarification,
            currentLocation,
            currentLocationStatus,
            currentLocationCapturedAt,
            lastClarificationKey: pendingClarification.key,
            assumptions: lastAssumptions,
            llmPlan: validated.value.plan,
            replanAttempts,
          });
        }
      }

      const origin = findLocation(locations, "origin")?.selected ?? null;
      const destination = findLocation(locations, "destination")?.selected ?? null;
      const waypoints = tripIntent.waypoints
        .map((_, index) => findLocation(locations, `waypoint:${index}`)?.selected)
        .filter((location): location is LocationResult => Boolean(location));

      if (
        executed.failures.length === 0 &&
        origin &&
        destination &&
        executed.route &&
        waypoints.length === tripIntent.waypoints.length &&
        executed.proposalRoute
      ) {
        let selectedWaypoints = waypoints;
        let selectedRoute = executed.proposalRoute ?? executed.route!;
        let proposalIntent = tripIntent;
        let explanation = waypoints.length > 0
          ? `Here's a route from ${displayName(origin)} to ${displayName(destination)} with ${waypoints.length === 1 ? "one stop" : `${waypoints.length} stops`}.`
          : `Here's a route from ${displayName(origin)} to ${displayName(destination)}.`;
        let proposal = buildProposal(
          request.state.proposal,
          origin,
          destination,
          selectedWaypoints,
          selectedRoute,
          proposalIntent,
          lastAssumptions,
          explanation,
        );
        let alternatives: TripProposal[] = [];
        if (!hasConstraintWork(tripIntent) && waypoints.length === 1) {
          alternatives = executed.candidateRoutes
            .filter(item => item.location.id !== waypoints[0]!.id && item.route.legs.length === 2)
            .map(item => ({
              ...buildProposal(request.state.proposal, origin, destination, [item.location],
                item.route, tripIntent, [], "Review this alternative."),
              proposalId: proposal.proposalId,
            }));
        }
        let diagnostics: Record<string, unknown> | null = null;

        if (hasConstraintWork(tripIntent)) {
          request.budget?.progress("constraints");
          const started = performance.now();
          const evaluated = await evaluateTripProposal({
            runtime,
            intent: tripIntent,
            origin,
            destination,
            waypoints,
            route: selectedRoute,
            baselineRoute: executed.baselineRoute,
            candidateRoutes: executed.candidateRoutes,
            stopEstimates: executed.stopEstimates,
          });
          if (request.budget) request.budget.constraintMs += Math.round(performance.now() - started);
          selectedWaypoints = evaluated.waypoints;
          selectedRoute = evaluated.route;
          proposalIntent = evaluated.intent;
          lastAssumptions = [...lastAssumptions, ...evaluated.assumptions];
          proposal = applyEvaluationToProposal(
            buildProposal(
              request.state.proposal,
              origin,
              destination,
              selectedWaypoints,
              selectedRoute,
              proposalIntent,
              lastAssumptions,
              explanation,
            ),
            evaluated.evaluation,
            evaluated.stopDurations,
            true,
          );
          proposal = {
            ...proposal,
            arrivalDeadlineAt: evaluated.evaluation.arrivalDeadlineAt,
          };
          alternatives = evaluated.alternatives.slice(0, 3).map(item => {
            const durations = item.waypoints.map((waypoint, index) => ({
              ...(evaluated.stopDurations[evaluated.waypoints.findIndex(w => w.id === waypoint.id)] ??
                evaluated.stopDurations[index]!),
              name: displayName(waypoint),
            }));
            const alternate = buildProposal(request.state.proposal, origin, destination,
              item.waypoints, item.route, proposalIntent, [], "Review this alternative.");
            return applyEvaluationToProposal({ ...alternate, proposalId: proposal.proposalId },
              item.evaluation, durations, true);
          });
          diagnostics = {
            extractedConstraints: proposalIntent.constraints,
            evaluations: evaluated.evaluation.evaluations,
            conflicts: evaluated.evaluation.conflicts,
            feasibility: evaluated.evaluation.feasibility,
            baselineRoute: evaluated.baselineRoute
              ? { distanceMeters: evaluated.baselineRoute.distanceMeters, durationSeconds: evaluated.baselineRoute.durationSeconds }
              : null,
            candidateRoute: { distanceMeters: selectedRoute.distanceMeters, durationSeconds: selectedRoute.durationSeconds },
            alternativesEvaluated: evaluated.alternativesEvaluated,
            rankingExplanation: evaluated.evaluation.rankingExplanation,
            tripDurationSeconds: evaluated.evaluation.tripDurationSeconds,
            arrivalAt: evaluated.evaluation.arrivalAt,
          };
          lastConstraintEvaluation = diagnostics;
          if (evaluated.evaluation.feasibility === "infeasible") {
            explanation = evaluated.evaluation.conflicts[0]?.explanation
              ?? "This route does not satisfy every required constraint.";
            proposal = { ...proposal, explanation };
            lastConstraintProposal = proposal;
            lastConstraintPlan = validated.value.plan;
            lastConstraintExplanation = explanation;
            if (replanAttempts < MAX_REPLAN_ATTEMPTS && (!request.budget || request.budget.remaining() > 2_000)) {
              failures = evaluated.evaluation.conflicts.map((conflict) => ({
                stepId: null,
                tool: "evaluate_constraints",
                code: "constraint_conflict",
                message: conflict.explanation,
                retryable: true,
              }));
              replanAttempts += 1;
              continue;
            }
          } else if (evaluated.evaluation.feasibility === "unknown") {
            explanation = `${explanation} Some required constraints could not be verified.`;
            proposal = { ...proposal, explanation };
          } else if (evaluated.evaluation.rankingExplanation) {
            explanation = `${explanation} ${evaluated.evaluation.rankingExplanation}`;
            proposal = { ...proposal, explanation };
          }
        }

        return resultFromState(runtime, {
          proposal,
          clarificationQuestion: null,
          explanation,
          usage,
          locationRequest: null,
          locations,
          pendingClarification: null,
          currentLocation,
          currentLocationStatus,
          currentLocationCapturedAt,
          lastClarificationKey: null,
          assumptions: lastAssumptions,
          llmPlan: validated.value.plan,
          replanAttempts,
          alternatives,
          constraintDiagnostics: diagnostics,
        });
      }

      failures = executed.failures.length > 0
        ? executed.failures
        : [{
            stepId: null,
            tool: null,
            code: "incomplete_plan",
            message: "The plan finished without a verified origin, destination, and route.",
            retryable: true,
          }];
      replanAttempts += 1;
      if (runtime.failedCalls.size && [...runtime.failedCalls.values()].some(count => count >= 2)) break;
    }

    if (lastConstraintProposal && lastConstraintExplanation) {
      return resultFromState(runtime, {
        proposal: lastConstraintProposal,
        clarificationQuestion: null,
        explanation: lastConstraintExplanation,
        usage,
        locationRequest: null,
        locations,
        pendingClarification: null,
        currentLocation,
        currentLocationStatus,
        currentLocationCapturedAt,
        lastClarificationKey: null,
        assumptions: lastAssumptions,
        llmPlan: lastConstraintPlan,
        replanAttempts,
        constraintDiagnostics: lastConstraintEvaluation,
        planFailures: failures,
      });
    }

    const code = failures.find(f => f.code === "timeout" || f.code === "unavailable")?.code ?? failures[0]?.code;
    if (request.budget) request.budget.failure = code;
    const explanation = code === "timeout" ? "The map service timed out. Retry or use Directions."
      : code === "unavailable" ? "The map service is unavailable. Retry or use Directions."
      : code === "invalid_plan" ? "I couldn't validate the plan. Try rephrasing or use Directions."
      : "I couldn't create a verified trip proposal. You can continue planning manually in Directions.";
    return resultFromState(runtime, {
      proposal: null,
      clarificationQuestion: null,
      explanation,
      usage,
      locationRequest: null,
      locations,
      pendingClarification,
      currentLocation,
      currentLocationStatus,
      currentLocationCapturedAt,
      lastClarificationKey: pendingClarification?.key ?? null,
      assumptions: lastAssumptions,
      llmPlan: previousPlan,
      replanAttempts,
      planFailures: failures,
    });
  }
}

export class OrchestrationTimeoutError extends PlanningTimeoutError {}
export class OrchestrationLimitError extends PlanningLimitError {}
export const agentOrchestrator = new AgentOrchestrator();
