import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocationResult } from "@gosmart/shared";
import type { Turn } from "../src/ai/agent-contracts.js";
import { canPropose, executeTool } from "../src/ai/agent-tools.js";
import { RequestBudget } from "../src/ai/budget.js";
import { createEmptyConversationState } from "../src/ai/conversation.store.js";
import { applyUpdate } from "../src/ai/draft.js";
import { geoapifyProvider } from "../src/places/geoapify.provider.js";
import { routeService } from "../src/routes/routes.service.js";

const place = (label: string, longitude: number): LocationResult => ({
  id: label, label, longitude, latitude: 47, resultType: "amenity",
});

function plan(): Turn {
  const turn: Turn = {
    state: createEmptyConversationState(), budget: new RequestBudget(), attempts: new Map(),
    userId: "user", message: "Drive from Home to Office", intent: "plan_trip", locationRequest: false,
  };
  applyUpdate(turn, { edits: [
    { action: "set", field: "origin", query: "Home" },
    { action: "set", field: "destination", query: "Office" },
  ] });
  return turn;
}

function call(turn: Turn, name: string, args: unknown = {}) {
  return executeTool(turn, { id: name, name, args });
}

function route(durationSeconds: number, hasStop: boolean) {
  const leg = { durationSeconds: durationSeconds / 2, distanceMeters: durationSeconds * 5, instructions: [] };
  return {
    geometry: { type: "MultiLineString" as const, coordinates: [[[-53, 47], [-52, 47]]] },
    durationSeconds, distanceMeters: durationSeconds * 10,
    legs: hasStop ? [leg, leg] : [{ ...leg, durationSeconds, distanceMeters: durationSeconds * 10 }],
  };
}

describe("agent tools", () => {
  let turn: Turn;
  afterEach(() => turn?.budget.close());

  it("keeps ambiguous branches open and refuses to route through unresolved fields", async () => {
    turn = plan();
    vi.spyOn(geoapifyProvider, "forwardGeocode").mockImplementation(async query =>
      query === "Home" ? [place("Home", -53)] : [
        { ...place("Office East", -52), name: "Office" },
        { ...place("Office West", -54), name: "Office" },
      ]);
    await Promise.all(["origin", "destination"].map(field => call(turn, "geocode_place", { field })));
    expect(turn.state.draft.origin?.selected?.label).toBe("Home");
    expect(turn.state.draft.destination?.selected).toBeNull();
    expect(turn.state.draft.destination?.candidates).toHaveLength(2);
    expect(await call(turn, "compute_route")).toMatchObject({ ok: false });
    expect(await call(turn, "geocode_place", { field: "destination", query: "Home" })).toMatchObject({ ok: false });
  });

  it("compares stops against the same time limit, retaining the infeasible primary route", async () => {
    turn = plan();
    const { draft } = turn.state;
    draft.origin!.selected = place("Home", -53);
    draft.destination!.selected = place("Office", -52);
    turn.message = "Stop for coffee along the route for 5 minutes and finish within 30 minutes";
    expect(applyUpdate(turn, {
      edits: [{ action: "add", field: "stop", query: "coffee", selection: "along_route", minutes: 5 }],
      constraints: [{ action: "set", type: "maximum_duration", wording: "30 minutes" }],
    })).toMatchObject({ ok: true });
    const stop = turn.state.draft.stops[0]!;
    vi.spyOn(geoapifyProvider, "searchNearbyPlaces").mockResolvedValue([
      place("Cafe A", -52.75), place("Cafe B", -52.25),
    ]);
    const compute = vi.spyOn(routeService, "compute").mockImplementation(async input => {
      const coffee = input.waypoints[0];
      if (!coffee) return route(600, false);
      // The shorter detour takes longer to drive.
      if (coffee.longitude === -52.75) return { ...route(1800, true), distanceMeters: 8000 };
      return route(900, true);
    });
    expect(await call(turn, "search_along_route", { field: stop.id })).toMatchObject({ ok: true });
    expect(await call(turn, "compute_route")).toMatchObject({ ok: true });
    expect(await call(turn, "compare_alternatives")).toMatchObject({ ok: true });
    expect(compute).toHaveBeenCalledTimes(3);
    expect(turn.state.proposal).toMatchObject({ feasibility: "infeasible", canConfirm: false });
    expect(turn.state.alternatives).toMatchObject([{ feasibility: "feasible", canConfirm: true }]);
    expect(canPropose(turn.state)).toBe(true);
    turn.state.draft.stops[0]!.selected = place("New stop", -52.5);
    expect(canPropose(turn.state)).toBe(false);
    expect(await call(turn, "evaluate_constraints")).toMatchObject({ ok: false });
  });

  it("bounds failed lookups and propagates cancellation", async () => {
    turn = plan();
    const lookup = vi.spyOn(geoapifyProvider, "forwardGeocode").mockRejectedValue(new Error("provider failure"));
    for (let i = 0; i < 3; i++) {
      expect(await call(turn, "geocode_place", { field: "origin" })).toMatchObject({ ok: false, retryable: i === 0 });
    }
    expect(lookup).toHaveBeenCalledTimes(2);
    turn.budget.cancel();
    await expect(call(turn, "get_current_time")).rejects.toBe(turn.budget.signal.reason);
  });
});
