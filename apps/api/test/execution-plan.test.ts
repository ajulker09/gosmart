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
});
