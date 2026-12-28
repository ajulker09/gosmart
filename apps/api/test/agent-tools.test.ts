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
  id: label, label, longitude, latitude: 47, resultType: "amenity", timezone: "America/Halifax",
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

  it("blocks unanchored business lookups and filters cached results before expanding the radius", async () => {
    turn = plan();
    turn.message = "Add the nearest bakery";
    applyUpdate(turn, { edits: [{ action: "add", field: "stop", query: "bakery", selection: "nearest" }] });
    const stop = turn.state.draft.stops[0]!;
    const global = vi.spyOn(geoapifyProvider, "forwardGeocode").mockResolvedValue([]);
    const nearby = vi.spyOn(geoapifyProvider, "searchNearbyPlaces").mockResolvedValue([place("Local", -53.1)]);
    expect(await call(turn, "geocode_place", { field: stop.id })).toMatchObject({ ok: false });
    expect(global).not.toHaveBeenCalled();
    expect(nearby).not.toHaveBeenCalled();
    turn.state.draft.origin!.selected = place("Home", -53);
    turn.state.cache.push({
      key: JSON.stringify(["search_nearby_places", { query: "bakery", latitude: 47, longitude: -53, limit: 5, radiusMeters: 5000 }]),
      result: { candidates: [place("Distant", 100)] }, at: Date.now(),
    });
    expect(await call(turn, "geocode_place", { field: stop.id })).toMatchObject({ ok: true, data: { selected: "Local" } });
    expect(nearby).toHaveBeenCalledWith("bakery", expect.objectContaining({ radiusMeters: 20000 }));
    expect(stop.candidates).toHaveLength(1);
  });

  it("resolves multiple along-route stops in order without routing through remote candidates", async () => {
    turn = plan();
    turn.state.draft.origin!.selected = place("Home", -53);
    turn.state.draft.destination!.selected = place("Office", -52);
    turn.message = "Add coffee and fuel on the way, arrive within 45 minutes";
    applyUpdate(turn, {
      edits: ["coffee", "fuel"].map(query => ({ action: "add", field: "stop", query, selection: "along_route", minutes: 0 })),
      constraints: [{ action: "set", type: "arrival_deadline", wording: "arrive within 45 minutes" }],
    });
    const stops = turn.state.draft.stops;
    vi.spyOn(geoapifyProvider, "searchNearbyPlaces").mockImplementation(async (query, options) =>
      [place("Remote", 100), place(query, options.proximity!.longitude)]);
    const compute = vi.spyOn(routeService, "compute").mockImplementation(async ({ waypoints }) => ({
      ...route(600, false), legs: Array.from({ length: waypoints.length + 1 }, () => route(600, false).legs[0]!),
    }));
    for (const stop of stops) {
      expect(await call(turn, "search_along_route", { field: stop.id })).toMatchObject({ ok: true });
      expect(stop.minutes).toBeNull();
    }
    expect(compute.mock.calls.every(([input]) => input.waypoints.every(point => point.longitude < 0))).toBe(true);
    await call(turn, "compute_route");
    await call(turn, "evaluate_constraints");
    expect(turn.state.proposal).toMatchObject({ feasibility: "feasible", estimatedStopDurationSeconds: 1800 });
  });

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

  it("retries a named business locally and excludes a distant branch", async () => {
    turn = plan();
    const origin = { ...place("Downtown St. John's", -52.71), city: "St. John's", country: "Canada" };
    const remote = { ...place("Tim Hortons, Wasaga Beach", -80.0), name: "Tim Hortons", city: "Wasaga Beach", country: "Canada" };
    const local = { ...place("Tim Hortons, Torbay Road", -52.72), name: "Tim Hortons", city: "St. John's", country: "Canada" };
    turn.state.draft.origin!.selected = origin;
    turn.state.draft.destination = {
      id: "destination", query: "Tim Hortons", selection: "named", minutes: null,
      candidates: [], selected: null,
    };
    vi.spyOn(geoapifyProvider, "forwardGeocode").mockResolvedValue([remote]);
    const nearby = vi.spyOn(geoapifyProvider, "searchNearbyPlaces").mockResolvedValue([local]);

    expect(await call(turn, "geocode_place", { field: "destination" })).toMatchObject({
      ok: true, data: { selected: local.label },
    });
    expect(turn.state.draft.destination.candidates.map(candidate => candidate.location.id)).toEqual([local.id]);
    expect(nearby).toHaveBeenCalledWith("Tim Hortons", expect.objectContaining({ radiusMeters: 5_000 }));
  });

  it("generalizes nearest-category filtering to another geographic region", async () => {
    turn = plan();
    const origin = { ...place("Sydney CBD", 151.21), latitude: -33.87, city: "Sydney", country: "Australia" };
    const local = { ...place("CBD Pharmacy", 151.215), latitude: -33.87, city: "Sydney", country: "Australia" };
    const distant = { ...place("Perth Pharmacy", 115.86), latitude: -31.95, city: "Perth", country: "Australia" };
    turn.state.draft.origin!.selected = origin;
    turn.state.draft.destination = {
      id: "destination", query: "pharmacy", selection: "nearest", minutes: null,
      candidates: [], selected: null,
    };
    vi.spyOn(geoapifyProvider, "searchNearbyPlaces").mockResolvedValue([distant, local]);

    expect(await call(turn, "search_nearby_places", { field: "destination" })).toMatchObject({ ok: true });
    expect(turn.state.draft.destination.selected?.id).toBe(local.id);
    expect(turn.state.draft.destination.candidates.map(candidate => candidate.location.id)).toEqual([local.id]);
  });

  it("rejects an extreme detour on an ordinary local stop", async () => {
    turn = plan();
    turn.state.draft.origin!.selected = place("Home", -52.72);
    turn.state.draft.destination!.selected = place("Office", -52.70);
    turn.message = "Add the nearest coffee stop";
    expect(applyUpdate(turn, {
      edits: [{ action: "add", field: "stop", query: "coffee", selection: "nearest" }],
    })).toMatchObject({ ok: true });
    const stop = turn.state.draft.stops[0]!;
    stop.selected = place("Remote Coffee", -123.1);
    stop.candidates = [{ candidateId: stop.selected.id, rank: 1, location: stop.selected, score: 1, distanceMeters: 6_000_000 }];
    vi.spyOn(routeService, "compute")
      .mockResolvedValueOnce({ ...route(400_000, true), distanceMeters: 6_418_000 })
      .mockResolvedValueOnce({ ...route(600, false), distanceMeters: 8_000 });

    expect(await call(turn, "compute_route")).toMatchObject({ ok: true });
    expect(await call(turn, "evaluate_constraints")).toMatchObject({
      ok: false, error: expect.stringMatching(/too far/i),
    });
    expect(stop.selected).toBeNull();
    expect(turn.state.route).toBeNull();
    expect(turn.state.proposal).toBeNull();
  });
});
