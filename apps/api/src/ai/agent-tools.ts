import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { ComputedRoute, LocationResult, TripProposal } from "@gosmart/shared";
import { formatZonedClock } from "./time-math.js";
import { isGenericCategoryQuery } from "../places/place-categories.js";
import { geoapifyProvider } from "../places/geoapify.provider.js";
import { isValidTimeZone } from "./time-math.js";
import { tripIdSchema } from "../trips/trips.validation.js";
import type { ConversationState, DraftPlace, FunctionCall, ToolReply, Turn } from "./agent-contracts.js";
import { getClock } from "./clock.js";
import { TOOL_CACHE_TTL_MS } from "./conversation.store.js";
import { evaluatePlans, tripTimezone, type RoutePlan } from "./constraint-planning.js";
import type { StopDurationFact } from "./constraint-engine.js";
import { invalidateEvidence, invalidateRoutes } from "./draft.js";
import {
  dedupeCandidates,
  distanceMeters,
  displayName,
  filterRelevantCandidates,
  isCurrentLocationQuery,
  normalizeText,
  pickDelegatedCandidate,
  preferGeographicMatches,
  queryMentionsCity,
  rankCandidates,
  shouldAutoSelect,
  type Coordinate,
} from "./location-resolution.js";
import { MAX_ALONG_ROUTE_EVALUATIONS, MAX_ALTERNATIVES, waypointPermutations } from "./route-optimizer.js";
import { toolRegistry, type ToolName } from "./tool-registry.js";

const empty = z.strictObject({});
const placeArgs = z.strictObject({ field: z.string().trim().min(1).max(80) });
const routeArgs = z.strictObject({ baseline: z.boolean().optional() });
const cacheMs = TOOL_CACHE_TTL_MS;
const maxCalls = 20;
const NEARBY_RADII_METERS = [5_000, 20_000, 50_000] as const;
const MAX_CONTEXT_DISTANCE_METERS = NEARBY_RADII_METERS.at(-1)!;
const ADMINISTRATIVE_RESULTS = new Set(["city", "county", "state", "country", "suburb", "postcode"]);

class ToolError extends Error {
  constructor(message: string, readonly retryable = false) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ToolError("Invalid tool arguments.");
  return parsed.data;
}

function signature(name: string, input: unknown) {
  return JSON.stringify([name, input]);
}

async function read<T>(
  turn: Turn,
  name: Exclude<ToolName, "save_trip">,
  input: unknown,
  schema: z.ZodType<T>,
): Promise<T> {
  const { state, budget, attempts } = turn;
  budget.remaining();
  const key = signature(name, input);
  const cacheable = name !== "list_trips" && name !== "get_trip";
  const cached = cacheable && state.cache.find(item => item.key === key && Date.now() - item.at < cacheMs);
  if (cached) {
    const parsed = schema.safeParse(cached.result);
    if (parsed.success) {
      budget.tools.push({ name, cached: true, ms: 0, outcome: "success" });
      return parsed.data;
    }
  }
  if (budget.tools.filter(item => !item.cached).length >= maxCalls) {
    throw new ToolError("The tool limit for this turn has been reached.");
  }
  const count = attempts.get(key) ?? 0;
  if (count >= 2) throw new ToolError("This lookup has already failed twice.");
  attempts.set(key, count + 1);
  const trace = { name, cached: false, ms: 0, outcome: "failed" };
  budget.tools.push(trace);
  const start = performance.now();
  try {
    const result = await budget.wait(toolRegistry.execute(name, input, {
      userId: turn.userId, canPersist: false, signal: budget.signal,
    }));
    if (!result.success) {
      trace.outcome = result.error.code;
      throw new ToolError(result.error.message, result.error.retryable && count === 0);
    }
    const parsed = schema.safeParse(result.data);
    if (!parsed.success) throw new ToolError("Invalid tool output.", count === 0);
    trace.outcome = "success";
    attempts.delete(key);
    const emptySearch = (name === "geocode_place" || name === "search_nearby_places")
      && toolRegistry.definitions.geocode_place.outputSchema.parse(parsed.data).candidates.length === 0;
    if (cacheable && !emptySearch) {
      state.cache = state.cache.filter(item => item.key !== key).slice(-49);
      state.cache.push({ key, result: parsed.data, at: Date.now() });
    }
    return parsed.data;
  } finally {
    trace.ms = Math.round(performance.now() - start);
  }
}

function freshGps(state: ConversationState) {
  if (!state.gps || state.gpsStatus !== "resolved") return null;
  const age = Date.now() - Date.parse(state.gps.capturedAt);
  return age >= 0 && age <= 5 * 60_000 ? state.gps.location : null;
}

function samePlace(a: LocationResult | null, b: LocationResult | null) {
  return a && b && a.id === b.id && a.latitude === b.latitude && a.longitude === b.longitude;
}

function currentLocation(turn: Turn) {
  const { state } = turn;
  const gps = freshGps(state);
  const origin = state.draft.origin;
  if (origin && origin.selection !== "gps") throw new ToolError("Use the specified starting point.");
  if (!gps) {
    if (origin?.selection === "gps" && origin.selected) {
      origin.selected = null;
      invalidateRoutes(state);
    }
    if (["denied", "timeout", "unavailable"].includes(state.gpsStatus)) {
      throw new ToolError("Current location is unavailable. Ask for a starting point.");
    }
    state.gpsStatus = "requested";
    throw new ToolError("Current location needs the user's permission.");
  }
  if (!origin || origin.selection === "gps" && !samePlace(origin.selected, gps)) {
    invalidateRoutes(state);
    state.draft.origin = {
      id: "origin", query: "current location", minutes: null, selection: "gps", candidates: [], selected: gps,
    };
  }
  return { label: gps.label };
}

function fieldPlace(state: ConversationState, field: string) {
  const { origin, destination, stops } = state.draft;
  const place = [origin, destination, ...stops].find(item => item?.id === field);
  if (!place) throw new ToolError("This field is missing from the draft.");
  return place;
}

function endpoints(state: ConversationState) {
  const { origin, destination } = state.draft;
  if (!origin?.selected || !destination?.selected) {
    throw new ToolError("Resolve the origin and destination first.");
  }
  if (origin.selection === "gps" && !samePlace(origin.selected, freshGps(state))) {
    throw new ToolError("Get a fresh current location first.");
  }
  return { origin: origin.selected, destination: destination.selected };
}

function resolvedStops(state: ConversationState, except?: DraftPlace): RoutePlan["stops"] {
  return state.draft.stops.filter(stop => stop !== except).map(stop => {
    if (!stop.selected) throw new ToolError("Resolve all stops first.");
    return { ...stop, selected: stop.selected };
  });
}

function coordinate({ latitude, longitude }: Coordinate) {
  return { latitude, longitude };
}

function routeInput(state: ConversationState, stops: LocationResult[], destination = endpoints(state).destination) {
  const origin = state.draft.origin!.selected!;
  return { origin: coordinate(origin), destination: coordinate(destination), waypoints: stops.map(coordinate) };
}

async function routeFor(turn: Turn, stops: LocationResult[], destination?: LocationResult): Promise<ComputedRoute> {
  turn.budget.progress("routes");
  const input = routeInput(turn.state, stops, destination);
  const schema = toolRegistry.definitions.compute_route.outputSchema.refine(route => route.legs.length === stops.length + 1);
  return read(turn, "compute_route", input, schema);
}

function matchesRoute(state: ConversationState, route: ComputedRoute, stops: LocationResult[]) {
  const key = signature("compute_route", routeInput(state, stops));
  const cached = state.cache.find(item => item.key === key);
  return !!cached && Date.now() - cached.at < cacheMs && isDeepStrictEqual(cached.result, route);
}

/** A restored preview represents the original journey, including its recorded origin. */
export function canPropose(state: ConversationState, restoring = false): boolean {
  const { proposal, draft, route } = state;
  if (!proposal || !route || proposal.revision !== state.revision || !(Date.parse(proposal.expiresAt) > Date.now())) return false;
  if (draft.stops.length && (!state.baseline || !matchesRoute(state, state.baseline, []))) return false;
  if (state.baseline && !suitableDetour(state.baseline, route) && draft.stops.some(stop =>
    !stop.selected || stop.selection !== "named" || !explicitlyLocated(stop.query, stop.selected))) return false;
  if (!draft.constraints.every(constraint => proposal.constraintEvaluations?.some(item =>
    item.constraintId === constraint.id && item.strength === constraint.strength && item.constraintType === constraint.type
  ))) return false;
  if (!samePlace(draft.origin?.selected ?? null, proposal.origin)
    || !samePlace(draft.destination?.selected ?? null, proposal.destination)
    || !restoring && draft.origin?.selection === "gps" && !samePlace(draft.origin.selected, freshGps(state))
    || proposal.waypoints.length !== draft.stops.length
    || !isDeepStrictEqual(proposal.route, route)) return false;
  return draft.stops.every((stop, index) => {
    const waypoint = proposal.waypoints[index]!;
    return samePlace(stop.selected, waypoint)
      && (stop.minutes === null || stop.minutes * 60 === waypoint.estimatedStopDurationSeconds);
  }) && matchesRoute(state, route, proposal.waypoints);
}

/** Discard restored route evidence that is no longer backed by fresh tool results. */
export function revalidateEvidence(state: ConversationState): void {
  const now = Date.now();
  state.cache = state.cache.filter(item => now - item.at < cacheMs);
  const { origin, destination, stops } = state.draft;
  const anchor = origin?.selected;
  if (anchor) {
    for (const place of [destination, ...stops]) {
      if (!place || place.selection === "along_route") continue;
      const local = stops.includes(place) || isGenericCategoryQuery(place.query) ||
        ["nearest", "delegate", "fastest"].includes(place.selection);
      const valid = (location: LocationResult) => geographicallySuitable(place.query, [location], anchor, local).length > 0;
      place.candidates = place.candidates.filter(candidate => valid(candidate.location));
      if (place.selected && !valid(place.selected)) place.selected = null;
      state.choices = state.choices.filter(choice => choice.field !== place.id || !choice.candidateId ||
        place.candidates.some(item => item.candidateId === choice.candidateId));
    }
  }
  const endpointsReady = Boolean(origin?.selected && destination?.selected);
  const selected = stops.flatMap(stop => stop.selected ? [stop.selected] : []);
  const routeStale = state.route !== null
    && (!endpointsReady || selected.length !== stops.length || !matchesRoute(state, state.route, selected));
  const baselineStale = state.baseline !== null && (!endpointsReady || !matchesRoute(state, state.baseline, []));
  const proposalStale = state.proposal !== null && !canPropose(state);
  if (routeStale || baselineStale || proposalStale) {
    invalidateEvidence(state);
    return;
  }
  state.candidateRoutes = state.candidateRoutes.filter(({ route }) =>
    state.cache.some(item => item.key.startsWith('["compute_route",') && isDeepStrictEqual(item.result, route)));
}

async function computeRoute(turn: Turn, baseline: boolean) {
  const { state } = turn;
  const stops = baseline ? [] : resolvedStops(state).map(stop => stop.selected);
  const route = await routeFor(turn, stops);
  if (baseline) state.baseline = route;
  if (!baseline || state.draft.stops.length === 0) state.route = route;
  state.proposal = null;
  state.alternatives = [];
  return { baseline: baseline && state.draft.stops.length > 0, distanceMeters: route.distanceMeters, durationSeconds: route.durationSeconds };
}

async function nearby(turn: Turn, query: string, point: Coordinate) {
  for (const radiusMeters of NEARBY_RADII_METERS) {
    const result = await read(turn, "search_nearby_places", {
      query, ...coordinate(point), limit: 5, radiusMeters,
    }, toolRegistry.definitions.search_nearby_places.outputSchema);
    const local = result.candidates.filter(location =>
      !ADMINISTRATIVE_RESULTS.has(location.resultType) && distanceMeters(point, location) <= radiusMeters);
    const matches = isGenericCategoryQuery(query) ? local : filterRelevantCandidates(query, local)
      .filter(location => normalizeText(displayName(location)).includes(normalizeText(query))
        || normalizeText(location.label).includes(normalizeText(query)));
    if (matches.length) return matches.sort((a, b) => distanceMeters(point, a) - distanceMeters(point, b));
  }
  return [];
}

function explicitlyLocated(query: string, location: LocationResult) {
  // A city or state/province is specific enough to express intentional
  // long-distance travel. A country alone is too broad to justify a remote
  // branch of an otherwise local business search.
  return [location.city, location.state].some(value => queryMentionsCity(query, value));
}

function geographicallySuitable(
  query: string, locations: LocationResult[], context: Coordinate | null, strictlyLocal: boolean,
) {
  if (!context) return locations;
  return locations.filter(location => {
    if (distanceMeters(context, location) <= MAX_CONTEXT_DISTANCE_METERS) return true;
    if (strictlyLocal) return false;
    return explicitlyLocated(query, location) || ADMINISTRATIVE_RESULTS.has(location.resultType)
      && normalizeText(displayName(location)) === normalizeText(query);
  });
}

function sampleRoute(route: ComputedRoute) {
  const points = route.geometry.coordinates.flat().map(point => ({
    longitude: point[0]!, latitude: point[1]!,
  }));
  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    distances.push(distances[i - 1]! + distanceMeters(points[i - 1]!, points[i]!));
  }
  const length = distances.at(-1)!;
  if (!length) return [points[0]!];
  return [0.25, 0.5, 0.75].map(fraction => {
    const target = length * fraction;
    const index = distances.findIndex(distance => distance >= target);
    const previous = points[index - 1]!;
    const next = points[index]!;
    const ratio = (target - distances[index - 1]!) / (distances[index]! - distances[index - 1]!);
    return {
      latitude: previous.latitude + ratio * (next.latitude - previous.latitude),
      longitude: previous.longitude + ratio * (next.longitude - previous.longitude),
    };
  });
}

async function alongRoute(turn: Turn, place: DraftPlace) {
  const base = await routeFor(turn, turn.state.draft.stops.flatMap(stop =>
    stop !== place && stop.selected ? [stop.selected] : []));
  const results = await Promise.all(sampleRoute(base).map(point => nearby(turn, place.query, point)));
  return results.flat();
}

function routeStops(state: ConversationState, place: DraftPlace, candidate: LocationResult) {
  return state.draft.stops.flatMap(stop => stop === place ? [candidate] : stop.selected ? [stop.selected] : []);
}

function suitableDetour(base: ComputedRoute, route: ComputedRoute) {
  return route.distanceMeters - base.distanceMeters <= Math.max(25_000, Math.min(base.distanceMeters * 2, 80_000))
    && route.durationSeconds - base.durationSeconds <= Math.max(1_800, Math.min(base.durationSeconds * 2, 5_400));
}

async function chooseByRoute(turn: Turn, place: DraftPlace) {
  const { state } = turn;
  const previous = state.draft.stops.flatMap(stop => stop !== place && stop.selected ? [stop.selected] : []);
  const base = place === state.draft.destination ? null : await routeFor(turn, previous);
  const attempts = await Promise.allSettled(place.candidates.slice(0, MAX_ALONG_ROUTE_EVALUATIONS).map(async ({ location }) => {
    const route = place === state.draft.destination
      ? await routeFor(turn, previous, location)
      : await routeFor(turn, routeStops(state, place, location));
    return { location, route };
  }));
  turn.budget.signal.throwIfAborted();
  const routes = attempts.flatMap(item => item.status === "fulfilled" && (!base || suitableDetour(base, item.value.route)) ? [item.value] : []);
  place.candidates = place.candidates.filter(item => routes.some(route => samePlace(route.location, item.location)));
  if (!routes.length) throw new ToolError("No suitable route was available. Try another stop.");
  const measure = (route: ComputedRoute) => place.selection === "fastest" ? route.durationSeconds : route.distanceMeters;
  routes.sort((a, b) => measure(a.route) - measure(b.route));
  state.candidateRoutes = routes;
  return routes[0]!.location;
}

async function lookup(turn: Turn, name: string, field: string) {
  const { state } = turn;
  const { origin, destination, stops } = state.draft;
  const place = fieldPlace(state, field);
  if (place.selection === "gps" || isCurrentLocationQuery(place.query)) throw new ToolError("Use get_current_location for the GPS origin.");
  if (name === "search_along_route" && !stops.includes(place)) throw new ToolError("Along-route search is for stops.");
  if (place.selection === "along_route" && name !== "search_along_route") throw new ToolError("Use search_along_route for this stop.");
  const context = place === origin || !origin || origin.selection === "gps"
    ? freshGps(state) : origin.selected;
  if (!place.selected) {
    turn.budget.progress("locations");
    const generic = isGenericCategoryQuery(place.query);
    const strictlyLocal = stops.includes(place) || generic || ["nearest", "fastest", "delegate"].includes(place.selection);
    if (strictlyLocal && !context) throw new ToolError("Resolve the starting point before searching nearby.");
    let matches: LocationResult[];
    if (name === "search_along_route") {
      matches = await alongRoute(turn, place);
    } else if (name === "search_nearby_places" || strictlyLocal) {
      if (!context || place === origin) throw new ToolError("Resolve the starting point before searching nearby.");
      matches = await nearby(turn, place.query, context);
    } else {
      const result = await read(turn, "geocode_place", {
        query: place.query, limit: 5, ...(context ? { proximity: coordinate(context) } : {}),
      }, toolRegistry.definitions.geocode_place.outputSchema);
      matches = geographicallySuitable(place.query, result.candidates, context, false);
      if (!matches.length && context) matches = await nearby(turn, place.query, context);
    }
    if (name !== "search_along_route") {
      matches = geographicallySuitable(place.query, matches, context, strictlyLocal);
    }
    const unique = dedupeCandidates(matches);
    const relevant = generic ? unique : filterRelevantCandidates(place.query, unique);
    const locations = preferGeographicMatches(place.query, relevant, null);
    const candidates = rankCandidates(place.query, locations, context);
    if (!candidates.length) throw new ToolError("No matching places found. Ask for a more specific location.");
    place.candidates = candidates;
    if (place.selection === "nearest" && context) {
      place.selected = pickDelegatedCandidate(candidates, "closest")!.location;
    } else if (place.selection === "delegate") {
      place.selected = pickDelegatedCandidate(candidates, "delegate")!.location;
    } else if (place.selection === "along_route" || place.selection === "fastest" && place !== origin && context) {
      place.selected = await chooseByRoute(turn, place);
    } else if (place.selection === "named" && !generic) {
      // Geographic proximity alone cannot distinguish branches with the same name.
      const bestName = normalizeText(displayName(candidates[0]!.location));
      const sameName = candidates.filter(item => normalizeText(displayName(item.location)) === bestName);
      const exact = bestName === normalizeText(place.query);
      if (sameName.length === 1 && (exact || shouldAutoSelect(candidates, place.query))) {
        place.selected = candidates[0]!.location;
      }
    }
  }
  return {
    field, selected: place.selected?.label ?? null,
    candidates: place.candidates.map(item => ({
      number: item.rank, label: item.location.label, distanceMeters: item.distanceMeters,
    })),
  };
}

async function duration(turn: Turn, stop: DraftPlace) {
  if (!stop.selected) throw new ToolError("Resolve the stop first.");
  const result = await read(turn, "estimate_stop_duration", {
    placeName: displayName(stop.selected), category: stop.query, requestedMinutes: stop.minutes,
  }, toolRegistry.definitions.estimate_stop_duration.outputSchema);
  return { field: stop.id, estimatedMinutes: result.estimatedMinutes, isEstimate: result.isEstimate };
}

function summary(proposal: TripProposal) {
  return {
    feasibility: proposal.feasibility, canConfirm: proposal.canConfirm,
    arrival: proposal.estimatedArrivalAt
      ? formatZonedClock(new Date(proposal.estimatedArrivalAt), proposal.timezone ?? "UTC") : null,
    timezone: proposal.timezone,
    distanceMeters: proposal.totalDistanceMeters, drivingSeconds: proposal.estimatedDrivingDurationSeconds,
    estimatedTripDurationSeconds: proposal.estimatedTripDurationSeconds,
    conflicts: proposal.conflicts, unresolvedConstraints: proposal.unresolvedConstraints,
    assumptions: proposal.assumptions, waypoints: proposal.waypoints.map(displayName),
  };
}

async function compare(turn: Turn, plans: RoutePlan[]) {
  const { state } = turn;
  const { stops } = plans[0]!;
  if (state.draft.allowReorder) {
    for (const order of waypointPermutations(stops).slice(1, MAX_ALTERNATIVES + 1)) {
      const route = await routeFor(turn, order.map(stop => stop.selected));
      plans.push({ route, stops: order });
    }
  }
  for (const stop of stops) {
    if (!["along_route", "delegate", "fastest"].includes(stop.selection)) continue;
    for (const { location } of stop.candidates.slice(0, MAX_ALONG_ROUTE_EVALUATIONS)) {
      if (samePlace(stop.selected, location) || plans.length > MAX_ALTERNATIVES) continue;
      const order = stops.map(item => item === stop ? { ...item, selected: location } : item);
      const route = await routeFor(turn, order.map(item => item.selected));
      if (!state.baseline || suitableDetour(state.baseline, route)) plans.push({ route, stops: order });
    }
  }
}

async function evaluate(turn: Turn, alternatives: boolean) {
  const { state, budget } = turn;
  const { origin, destination } = endpoints(state);
  const stops = resolvedStops(state);
  if (!state.route || !matchesRoute(state, state.route, stops.map(stop => stop.selected))) {
    throw new ToolError("Compute the current route first.");
  }
  if (!origin.timezone && !destination.timezone) {
    // Places results can omit timezone. Use the verified origin only for
    // timezone metadata and keep the original coordinates for routing.
    try {
      const metadata = await budget.wait(geoapifyProvider.reverseGeocode(origin.latitude, origin.longitude, budget.signal));
      if (metadata?.timezone && isValidTimeZone(metadata.timezone)) origin.timezone = metadata.timezone;
    } catch {
      budget.signal.throwIfAborted();
    }
  }
  if (stops.length && (!state.baseline || !matchesRoute(state, state.baseline, []))) {
    await computeRoute(turn, true);
  }
  if (stops.length && state.baseline && !suitableDetour(state.baseline, state.route)) {
    const unsuitable = stops.find(stop => stop.selection !== "named" || !explicitlyLocated(stop.query, stop.selected));
    if (unsuitable) {
      const selectedId = unsuitable.selected.id;
      const draftStop = state.draft.stops.find(stop => stop.id === unsuitable.id)!;
      draftStop.selected = null;
      draftStop.candidates = draftStop.candidates.filter(candidate => candidate.location.id !== selectedId);
      invalidateEvidence(state);
      throw new ToolError("That stop is too far from this journey. Search for a closer match.");
    }
  }
  const plans: RoutePlan[] = [{ route: state.route!, stops }];
  if (alternatives) await compare(turn, plans);
  budget.progress("constraints");
  const durations = new Map<string, StopDurationFact>();
  for (const stop of stops) {
    const result = await duration(turn, stop);
    durations.set(stop.id, { name: displayName(stop.selected), durationSeconds: result.estimatedMinutes * 60, isEstimate: result.isEstimate });
  }
  const start = performance.now();
  const [primary, ...options] = evaluatePlans(state, origin, destination, plans, durations);
  budget.constraintMs += Math.round(performance.now() - start);
  budget.remaining();
  state.proposal = primary!;
  state.revision = primary!.revision;
  const feasible = options.filter(option => option.feasibility === "feasible");
  // Show the earliest verified alternative even if it still misses the limit.
  // Its own evaluation keeps confirmation disabled until the user changes the requirement.
  const earliest = options.filter(option => option.estimatedArrivalAt)
    .sort((a, b) => Date.parse(a.estimatedArrivalAt!) - Date.parse(b.estimatedArrivalAt!))[0];
  state.alternatives = feasible.length || primary!.feasibility !== "infeasible" || !earliest
    ? feasible : [earliest];
  return alternatives ? { primary: summary(primary!), alternatives: state.alternatives.map(summary) } : summary(primary!);
}

function savedTripSummary(trip: z.infer<typeof toolRegistry.definitions.get_trip.outputSchema>["trip"]) {
  const { tripId, status, totalDistanceMeters, estimatedDurationSeconds, createdAt } = trip;
  return { tripId, status, totalDistanceMeters, estimatedDurationSeconds, createdAt, stops: trip.stops.map(stop => stop.name) };
}

async function run(turn: Turn, { name, args }: FunctionCall) {
  const { draft } = turn.state;
  switch (name) {
    case "get_current_location":
      parse(empty, args);
      return currentLocation(turn);
    case "get_current_time":
      parse(empty, args);
      return { now: getClock().now().toISOString(), timezone: tripTimezone(draft.origin?.selected, draft.destination?.selected) };
    case "geocode_place":
    case "search_nearby_places":
    case "search_along_route":
      return lookup(turn, name, parse(placeArgs, args).field);
    case "compute_route":
      return computeRoute(turn, parse(routeArgs, args).baseline ?? false);
    case "estimate_stop_duration": {
      const place = fieldPlace(turn.state, parse(placeArgs, args).field);
      if (!draft.stops.includes(place)) throw new ToolError("Choose a stop in the draft.");
      return duration(turn, place);
    }
    case "evaluate_constraints":
    case "compare_alternatives":
      parse(empty, args);
      return evaluate(turn, name === "compare_alternatives");
    case "get_trip": {
      const input = parse(z.strictObject({ tripId: tripIdSchema }), args);
      const { trip } = await read(turn, name, input, toolRegistry.definitions.get_trip.outputSchema);
      return { trip: savedTripSummary(trip) };
    }
    case "list_trips": {
      const input = parse(z.strictObject({ limit: z.number().int().min(1).max(20) }), args);
      const { trips } = await read(turn, name, input, toolRegistry.definitions.list_trips.outputSchema);
      return { trips: trips.map(savedTripSummary) };
    }
    default:
      throw new ToolError("Tool is not allowlisted.");
  }
}

export async function executeTool(turn: Turn, call: FunctionCall): Promise<ToolReply> {
  turn.budget.remaining();
  try {
    return { ok: true, data: await run(turn, call) };
  } catch (error) {
    turn.budget.signal.throwIfAborted();
    if (error instanceof ToolError) return { ok: false, error: error.message, retryable: error.retryable };
    return { ok: false, error: "The tool failed." };
  }
}
