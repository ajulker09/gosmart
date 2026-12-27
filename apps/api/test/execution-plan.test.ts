import { describe, expect, it } from "vitest";
import { createEmptyTripIntent } from "../src/ai/ai.schemas.js";
import { validateExecutionPlan, type ExecutionPlan } from "../src/ai/execution-plan.js";
import { conventionalPlan, extractedIntent } from "./ai.fixtures.js";

const hard = (text: string) => ({ text, strength: "hard" as const });

function trip() {
  const intent = createEmptyTripIntent();
  intent.origin = hard("Harbourfront");
  intent.destination = hard("Pearson Airport");
  return intent;
}

describe("execution plan validation", () => {
  it("binds a uniquely named stop to its actual index and rejects premature routing", () => {
    const intent = trip();
    intent.waypoints = [{ location: hard("Museum"), stopDurationMinutes: null }];
    const plan = conventionalPlan(intent, extractedIntent());
    plan.steps[2]!.arguments.waypointIndex = 1;
    const validated = validateExecutionPlan(plan, intent);
    expect(validated.ok && validated.value.orderedSteps[2]?.arguments.waypointIndex).toBe(0);
    plan.steps[2]!.dependsOn = ["route-final"];
    expect(validateExecutionPlan(plan, intent).ok).toBe(false);
  });
  it("accepts a dependency-ordered allowlisted plan", () => {
    const intent = trip();
    const result = validateExecutionPlan(conventionalPlan(intent, extractedIntent()), intent);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.orderedSteps.at(-1)?.tool).toBe("compute_route");
    }
  });

  it("rejects unauthorized tools, missing dependencies, and cyclic plans", () => {
    const intent = trip();
    const unauthorized = {
      ...conventionalPlan(intent, extractedIntent()),
      steps: [{
        ...conventionalPlan(intent, extractedIntent()).steps[0]!,
        tool: "save_trip" as ExecutionPlan["steps"][number]["tool"],
      }],
    };
    expect(validateExecutionPlan(unauthorized, intent).ok).toBe(false);

    const missing = conventionalPlan(intent, extractedIntent());
    missing.steps[0]!.dependsOn = ["missing-step"];
    expect(validateExecutionPlan(missing, intent).ok).toBe(false);

    const cyclic = conventionalPlan(intent, extractedIntent());
    cyclic.steps[0]!.dependsOn = [cyclic.steps.at(-1)!.id];
    cyclic.steps.at(-1)!.dependsOn = [cyclic.steps[0]!.id];
    expect(validateExecutionPlan(cyclic, intent).ok).toBe(false);
  });

  it("accepts a geocode query that names a stored clarification candidate", () => {
    const intent = createEmptyTripIntent();
    intent.origin = hard("Union Station railway station in Toronto");
    intent.destination = hard("Pearson Airport");
    const plan = conventionalPlan(intent, extractedIntent());
    const originStep = plan.steps.find((step) => step.arguments.field === "origin");
    expect(originStep).toBeTruthy();
    originStep!.arguments.query = "Toronto Union Station";

    expect(validateExecutionPlan(plan, intent).ok).toBe(false);
    expect(validateExecutionPlan(plan, intent, [{
      field: "origin",
      query: "Union Station railway station in Toronto",
      candidates: [{ location: { name: "Toronto Union Station", label: "Toronto Union Station, VIA Concourse" } }],
    }]).ok).toBe(true);
    originStep!.arguments.query = "Unrelated Bakery";
    expect(validateExecutionPlan(plan, intent, [{
      field: "origin",
      query: "Union Station railway station in Toronto",
      candidates: [{ location: { name: "Toronto Union Station", label: "Toronto Union Station, VIA Concourse" } }],
    }]).ok).toBe(false);
  });

  it("accepts a stop-duration step that omits names when the trip already has a stop", () => {
    const intent = trip();
    intent.waypoints = [{ location: hard("The Rooms"), stopDurationMinutes: 20 }];
    const plan = conventionalPlan(intent, extractedIntent());
    plan.steps.push({
      id: "stop_duration",
      tool: "estimate_stop_duration",
      purpose: "Record the requested stop duration.",
      dependsOn: [],
      arguments: {
        query: null,
        field: null,
        waypointIndex: 0,
        limit: null,
        proximityFrom: null,
        searchMode: null,
        includeWaypoints: null,
        placeName: null,
        category: null,
        requestedMinutes: null,
      },
    });
    expect(validateExecutionPlan(plan, intent).ok).toBe(true);
    expect(validateExecutionPlan(plan, trip()).ok).toBe(false);
  });
});
