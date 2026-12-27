import type { RequestBudget } from "./budget.js";
import { randomUUID } from "node:crypto";
import type { ComputedRoute, LocationResult, TripProposal } from "@gosmart/shared";
import type {
  CandidateSelection,
  IntentExtraction,
  PlaceSearch,
  StructuredTripIntent,
} from "./ai.schemas.js";
import type {
  CachedToolResult,
  ConversationState,
  CurrentLocationStatus,
} from "./conversation.store.js";
import {
  areNearDuplicates,
  clarificationForCandidates,
  dedupeCandidates,
  displayName,
  emptyResolvedLocation,
  isCurrentLocationQuery,
  matchStoredCandidate,
  pickDelegatedCandidate,
  distanceMeters,
  namedCityFromQuery,
  preferContextCountry,
  preferGeographicMatches,
  filterRelevantCandidates,
  queryCoverage,
  queryMentionsCity,
  rankCandidates,
  resolvedFromCandidate,
  shouldAutoSelect,
  unmatchedNameTokens,
  type Coordinate,
  type GeographicContext,
  type LocationField,
  type PendingClarification,
  type ResolvedLocation,
  type StoredCandidate,
} from "./location-resolution.js";
import { geoapifyProvider } from "../places/geoapify.provider.js";
import { isGenericCategoryQuery } from "../places/place-categories.js";
import { toolRegistry, type ToolContext, type ToolResult } from "./tool-registry.js";

export class PlanningTimeoutError extends Error {}
export class PlanningLimitError extends Error {}

export interface PlannerRequest {
  userId: string;
  message: string;
  tripIntent: StructuredTripIntent;
  extraction: IntentExtraction;
  state: ConversationState;
  currentLocation: LocationResult | null;
  currentLocationCapturedAt: string | null;
  locationStatus: CurrentLocationStatus | null;
}

export interface PlannerTrace {
  tool: string;
  arguments: unknown;
  result: ToolResult<unknown>;
  durationMs: number;
  reused: boolean;
}

export interface PlannerResult {
  proposal: TripProposal | null;
  clarificationQuestion: string | null;
  explanation: string;
  plan: Array<{ tool: string; arguments: unknown }>;
  traces: PlannerTrace[];
  locations: ResolvedLocation[];
  pendingClarification: PendingClarification | null;
  currentLocation: LocationResult | null;
  currentLocationStatus: CurrentLocationStatus;
  currentLocationCapturedAt: string | null;
  locationRequest: { purpose: "origin" } | null;
  toolCache: CachedToolResult[];
  lastClarificationKey: string | null;
  assumptions: string[];
}

export const MAX_TOOL_CALLS = 20;
export const PLANNING_DEADLINE_MS = 50_000;
const STALE_LOCATION_MS = 5 * 60_000;
export const MAX_ALONG_ROUTE_EVALUATIONS = 3;

export interface ToolRuntime {
  budget?: RequestBudget | undefined;
  userId: string;
  deadline: number;
  traces: PlannerTrace[];
  plan: Array<{ tool: string; arguments: unknown }>;
  cache: CachedToolResult[];
  failedCalls: Map<string, number>;
  newCalls: number;
  reusedCalls: number;
}

export function alreadyResolvedSearch(
  search: PlaceSearch,
  locations: ResolvedLocation[],
  intent: StructuredTripIntent,
): boolean {
  if (search.role === "destination") {
    const destination = findLocation(locations, "destination");
    return Boolean(destination?.status === "resolved" && destination.query === (intent.destination?.text ?? search.query));
  }
  return intent.waypoints.some((waypoint, index) => {
    const resolved = findLocation(locations, `waypoint:${index}`);
    return waypoint.location.text === search.query && resolved?.status === "resolved";
  });
}

export function inferPlaceSearch(intent: StructuredTripIntent): PlaceSearch | null {
  if (intent.destination && isGenericCategoryQuery(intent.destination.text)) {
    return { query: intent.destination.text, mode: "nearby", role: "destination" };
  }
  const waypoint = intent.waypoints.find((item) => isGenericCategoryQuery(item.location.text));
  if (waypoint) {
    return { query: waypoint.location.text, mode: "along_route", role: "waypoint" };
  }
  return null;
}

function unresolvedConstraints(intent: StructuredTripIntent): string[] {
  if (intent.constraints.length > 0) {
    return intent.constraints.map((constraint) => `${constraint.strength}: ${constraint.wording}`);
  }
  return [
    intent.arrivalDeadline,
    intent.budget,
    intent.maximumDetour,
    intent.departureTime,
    intent.maximumDuration,
    ...intent.fuelRequirements,
    ...intent.openingHoursRequirements,
    ...intent.accessibilityRequirements,
    ...intent.routePreferences,
    ...intent.otherPreferences,
  ]
    .filter((value): value is NonNullable<typeof value> => value !== null)
    .map(({ value, strength }) => `${strength}: ${value}`);
}

function signature(name: string, args: unknown): string {
  return `${name}:${JSON.stringify(args)}`;
}

export function findLocation(
  locations: ResolvedLocation[],
  field: LocationField,
): ResolvedLocation | undefined {
  return locations.find((location) => location.field === field);
}

export function upsertLocation(
  locations: ResolvedLocation[],
  next: ResolvedLocation,
): ResolvedLocation[] {
  const remaining = locations.filter((location) => location.field !== next.field);
  return [...remaining, next];
}

export function contextCoordinate(
  locations: ResolvedLocation[],
  currentLocation: LocationResult | null,
): Coordinate | null {
  const origin = findLocation(locations, "origin")?.selected;
  if (origin) return origin;
  if (currentLocation) return currentLocation;
  return null;
}

export function geographicContext(
  locations: ResolvedLocation[],
  currentLocation: LocationResult | null,
  field: LocationField,
): GeographicContext {
  const origin = findLocation(locations, "origin")?.selected ?? null;
  const source = field === "origin" ? currentLocation : origin ?? currentLocation;
  return {
    coordinate: source,
    city: source?.city ?? null,
    state: source?.state ?? null,
    country: source?.country ?? null,
  };
}

function rankingGeography(
  query: string,
  counterpartQuery: string | null,
  candidates: LocationResult[],
  base: GeographicContext,
): GeographicContext {
  const mentionedCity = candidates
    .map((candidate) => candidate.city)
    .find((city) => queryMentionsCity(query, city) || queryMentionsCity(counterpartQuery, city)) ?? null;
  if (mentionedCity) {
    const match = candidates.find((candidate) => (candidate.city ?? "").trim().toLocaleLowerCase() === mentionedCity.trim().toLocaleLowerCase());
    return {
      coordinate: queryMentionsCity(base.city, mentionedCity) || (base.city ?? "").trim().toLocaleLowerCase() === mentionedCity.trim().toLocaleLowerCase()
        ? base.coordinate
        : match ?? null,
      city: mentionedCity,
      state: match?.state ?? base.state,
      country: match?.country ?? base.country,
    };
  }
  if (
    base.city &&
    !queryMentionsCity(query, base.city) &&
    !queryMentionsCity(counterpartQuery, base.city)
  ) {
    return { ...base, coordinate: null };
  }
  return base;
}

function uniqueLocations(locations: LocationResult[]): LocationResult[] {
  const unique = new Map<string, LocationResult>();
  for (const location of locations) unique.set(location.id, location);
  return [...unique.values()];
}

function hasLocalMatch(candidates: LocationResult[], city: string | null): boolean {
  return Boolean(city && candidates.some((candidate) =>
    (candidate.city ?? "").trim().toLocaleLowerCase() === city.trim().toLocaleLowerCase(),
  ));
}

export function sampleRoutePoints(route: ComputedRoute, count: number): Coordinate[] {
  const points = route.geometry.coordinates.flat();
  if (points.length === 0) return [];
  const samples: Coordinate[] = [];
  for (let index = 1; index <= count; index += 1) {
    const point = points[Math.min(points.length - 1, Math.floor((points.length * index) / (count + 1)))];
    if (!point || point.length < 2) continue;
    samples.push({ longitude: point[0]!, latitude: point[1]! });
  }
  return samples;
}

export function asCandidates(result: ToolResult<unknown>): LocationResult[] {
  if (!result.success || typeof result.data !== "object" || result.data === null) return [];
  if (!("candidates" in result.data) || !Array.isArray(result.data.candidates)) return [];
  return result.data.candidates.filter((value): value is LocationResult =>
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    "latitude" in value &&
    "longitude" in value,
  );
}

export function asRoute(result: ToolResult<unknown>): ComputedRoute | null {
  if (!result.success || typeof result.data !== "object" || result.data === null) return null;
  if (!("distanceMeters" in result.data) || !("geometry" in result.data)) return null;
  return result.data as ComputedRoute;
}

export function tripFields(intent: StructuredTripIntent): Array<{ field: LocationField; query: string }> {
  const fields: Array<{ field: LocationField; query: string }> = [];
  if (intent.origin) fields.push({ field: "origin", query: intent.origin.text });
  if (intent.destination) fields.push({ field: "destination", query: intent.destination.text });
  intent.waypoints.forEach((waypoint, index) => {
    fields.push({ field: `waypoint:${index}`, query: waypoint.location.text });
  });
  return fields;
}

export function locationUnchanged(previous: ResolvedLocation | undefined, query: string): boolean {
  return Boolean(previous && previous.query === query && previous.status === "resolved" && previous.selected);
}

export async function executeTool(
  runtime: ToolRuntime,
  name: string,
  args: unknown,
): Promise<ToolResult<unknown>> {
  runtime.budget?.remaining(250);
  if (!runtime.budget && Date.now() > runtime.deadline) throw new PlanningTimeoutError();
  const key = signature(name, args);
  const cached = runtime.cache.find((entry) => entry.signature === key && entry.result.success);
  if (cached) {
    runtime.budget?.tools.push({ name, ms: 0, cached: true, outcome: "success" });
    runtime.reusedCalls += 1;
    runtime.traces.push({
      tool: name,
      arguments: args,
      result: cached.result,
      durationMs: 0,
      reused: true,
    });
    return cached.result;
  }
  if (runtime.newCalls >= MAX_TOOL_CALLS) throw new PlanningLimitError();
  if ((runtime.failedCalls.get(key) ?? 0) >= 2) throw new PlanningLimitError();
  runtime.budget?.progress(name === "compute_route" ? "routes" : name === "estimate_stop_duration" ? "constraints" : "locations");
  runtime.plan.push({ tool: name, arguments: args });
  const started = performance.now();
  const context: ToolContext = { userId: runtime.userId, canPersist: false, signal: runtime.budget?.signal };
  runtime.newCalls += 1;
  const result = await toolRegistry.execute(name, args, context);
  runtime.budget?.tools.push({ name, ms: Math.round(performance.now() - started), cached: false, outcome: result.success ? "success" : result.error.code });
  runtime.budget?.remaining();
  if (!result.success) runtime.failedCalls.set(key, (runtime.failedCalls.get(key) ?? 0) + 1);
  runtime.cache = [
    ...runtime.cache.filter((entry) => entry.signature !== key),
    { signature: key, name, result },
  ];
  runtime.traces.push({
    tool: name,
    arguments: args,
    result,
    durationMs: Math.round(performance.now() - started),
    reused: false,
  });
  return result;
}

export function pending(
  kind: PendingClarification["kind"],
  field: LocationField | null,
  question: string,
  previous: PendingClarification | null,
): PendingClarification {
  const key = `${kind}:${field ?? "none"}:${question}`;
  const askedCount = previous?.key === key ? previous.askedCount + 1 : 1;
  return { kind, field, question, askedCount, key };
}

function resultBase(request: PlannerRequest, runtime: ToolRuntime): Omit<
  PlannerResult,
  "proposal" | "clarificationQuestion" | "explanation" | "locationRequest" | "assumptions"
> {
  return {
    plan: runtime.plan,
    traces: runtime.traces,
    locations: request.state.locations,
    pendingClarification: request.state.pendingClarification,
    currentLocation: request.state.currentLocation,
    currentLocationStatus: request.state.currentLocationStatus,
    currentLocationCapturedAt: request.state.currentLocationCapturedAt,
    toolCache: runtime.cache,
    lastClarificationKey: request.state.lastClarificationKey,
  };
}

export async function labelCurrentLocation(location: LocationResult, signal?: AbortSignal): Promise<LocationResult> {
  try {
    const reverse = await geoapifyProvider.reverseGeocode(location.latitude, location.longitude, signal);
    if (!reverse) return { ...location, label: location.label || "Current location", resultType: "gps" };
    return {
      ...location,
      id: location.id.startsWith("gps:") ? location.id : `gps:${location.latitude},${location.longitude}`,
      label: reverse.label,
      resultType: "gps",
      ...(reverse.name ? { name: reverse.name } : {}),
      ...(reverse.addressLine1 ? { addressLine1: reverse.addressLine1 } : {}),
      ...(reverse.city ? { city: reverse.city } : {}),
      ...(reverse.state ? { state: reverse.state } : {}),
      ...(reverse.country ? { country: reverse.country } : {}),
      ...(reverse.timezone ? { timezone: reverse.timezone } : {}),
      ...(reverse.openingHours ? { openingHours: reverse.openingHours } : {}),
      ...(reverse.wheelchair ? { wheelchair: reverse.wheelchair } : {}),
    };
  } catch {
    return { ...location, label: location.label || "Current location", resultType: "gps" };
  }
}

export function gpsLocation(location: LocationResult): LocationResult {
  return {
    id: location.id.startsWith("gps:")
      ? location.id
      : `gps:${location.latitude},${location.longitude}`,
    label: location.label || "Current location",
    latitude: location.latitude,
    longitude: location.longitude,
    resultType: "gps",
    ...(location.name ? { name: location.name } : {}),
    ...(location.addressLine1 ? { addressLine1: location.addressLine1 } : {}),
    ...(location.city ? { city: location.city } : {}),
    ...(location.state ? { state: location.state } : {}),
    ...(location.country ? { country: location.country } : {}),
    ...(location.timezone ? { timezone: location.timezone } : {}),
    ...(location.openingHours ? { openingHours: location.openingHours } : {}),
    ...(location.wheelchair ? { wheelchair: location.wheelchair } : {}),
  };
}

export function isStale(capturedAt: string | null): boolean {
  if (!capturedAt) return false;
  const timestamp = Date.parse(capturedAt);
  return Number.isFinite(timestamp) && Date.now() - timestamp > STALE_LOCATION_MS;
}

export function originNeedsCurrentLocation(
  intent: StructuredTripIntent,
  extraction: IntentExtraction,
): boolean {
  if (extraction.originUsesCurrentLocation) return true;
  if (intent.origin && isCurrentLocationQuery(intent.origin.text)) return true;
  return intent.origin === null && (intent.destination !== null || intent.waypoints.length > 0);
}

export function hasExplicitOrigin(intent: StructuredTripIntent, extraction: IntentExtraction): boolean {
  if (extraction.originUsesCurrentLocation) return false;
  return Boolean(intent.origin && !isCurrentLocationQuery(intent.origin.text));
}

export function reuseNamedLocation(
  field: LocationField,
  query: string,
  previous: ResolvedLocation | undefined,
  extraction: IntentExtraction,
  message: string,
  pendingClarification: PendingClarification | null,
): { location: ResolvedLocation; assumption: string | null; clarification: string | null } | null {
  if (locationUnchanged(previous, query)) {
    return { location: previous!, assumption: null, clarification: null };
  }

  if (
    previous &&
    previous.status === "ambiguous" &&
    previous.candidates.length > 0 &&
    (pendingClarification?.field === field || extraction.answersPendingClarification)
  ) {
    const matched = matchStoredCandidate(previous.candidates, extraction.candidateSelection, message);
    if (matched === "delegate" || matched === "closest") {
      const chosen = pickDelegatedCandidate(previous.candidates, matched);
      if (chosen) {
        return {
          location: resolvedFromCandidate(field, query, chosen, previous.candidates),
          assumption: `I'll use ${displayName(chosen.location)}.`,
          clarification: null,
        };
      }
    } else if (matched) {
      return {
        location: resolvedFromCandidate(field, query, matched, previous.candidates),
        assumption: null,
        clarification: null,
      };
    }
  }
  return null;
}

export async function resolveNamedLocation(
  runtime: ToolRuntime,
  field: LocationField,
  query: string,
  previous: ResolvedLocation | undefined,
  context: Coordinate | null,
  geography: GeographicContext,
  extraction: IntentExtraction,
  message: string,
  pendingClarification: PendingClarification | null,
  counterpartQuery: string | null,
): Promise<{ location: ResolvedLocation; assumption: string | null; clarification: string | null }> {
  const reused = reuseNamedLocation(field, query, previous, extraction, message, pendingClarification);
  if (reused) return reused;

  const geocodeArgs = {
    query,
    limit: 5,
    ...(context ? { proximity: context } : {}),
  };
  const geocode = await executeTool(runtime, "geocode_place", geocodeArgs);
  if (!geocode.success) {
    const retried = geocode.error.retryable
      ? await executeTool(runtime, "geocode_place", geocodeArgs)
      : geocode;
    if (!retried.success) {
      return {
        location: {
          ...emptyResolvedLocation(field, query),
          status: "not_found",
        },
        assumption: null,
        clarification: `I couldn't look up "${query}" right now. Please try again or choose another place.`,
      };
    }
    return finishGeocode(field, query, asCandidates(retried), context, geography, pendingClarification, counterpartQuery);
  }
  let candidates = asCandidates(geocode);
  const namedCity = namedCityFromQuery(query, candidates, geography.city);
  const counterpartCity = counterpartQuery
    ? namedCityFromQuery(counterpartQuery, candidates, geography.city)
    : null;
  const localCity = namedCity ?? counterpartCity ?? geography.city;
  const weakCoverage = candidates.length === 0 || candidates.every((candidate) => queryCoverage(query, candidate) < 0.75);
  const partialNameMatch = candidates.length > 0 && candidates.every((candidate) => unmatchedNameTokens(query, candidate).length > 0);
  const nearestDistance = context && candidates.length > 0
    ? Math.min(...candidates.map((candidate) => distanceMeters(context, candidate)))
    : null;
  const allFarFromContext = nearestDistance !== null && nearestDistance > 80_000 && !namedCity;
  if ((namedCity && !hasLocalMatch(candidates, namedCity)) || weakCoverage || partialNameMatch || allFarFromContext) {
    const remainder = localCity
      ? query.replace(new RegExp(localCity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " ").replace(/\s+/g, " ").trim()
      : query;
    const retryQueries = [
      [query, geography.state, geography.country].filter(Boolean).join(", "),
      [query, geography.country].filter(Boolean).join(", "),
      localCity ? `${query}, ${localCity}` : null,
      localCity && remainder ? `${remainder}, ${localCity}` : null,
    ].filter((value, index, values): value is string => Boolean(value) && value !== query && values.indexOf(value) === index);
    for (const retryQuery of retryQueries) {
      const retried = await executeTool(runtime, "geocode_place", {
        query: retryQuery,
        limit: 5,
        ...(context ? { proximity: context } : {}),
      });
      if (retried.success) candidates = uniqueLocations([...candidates, ...asCandidates(retried)]);
      if (
        hasLocalMatch(candidates, localCity) &&
        candidates.some((candidate) => queryCoverage(query, candidate) >= 0.75 && unmatchedNameTokens(query, candidate).length === 0)
      ) {
        break;
      }
    }
  }
  return finishGeocode(field, query, candidates, context, geography, pendingClarification, counterpartQuery);
}

export function finishGeocode(
  field: LocationField,
  query: string,
  candidates: LocationResult[],
  context: Coordinate | null,
  geography: GeographicContext,
  pendingClarification: PendingClarification | null,
  counterpartQuery: string | null,
  options: { allowAutoSelect?: boolean; offerClosest?: boolean } = {},
): { location: ResolvedLocation; assumption: string | null; clarification: string | null } {
  const unique = filterRelevantCandidates(query, dedupeCandidates(candidates));
  const rankedGeography = rankingGeography(query, counterpartQuery, unique, geography);
  const rankingContext = rankedGeography.coordinate ?? (
    rankedGeography.city && geography.city && rankedGeography.city !== geography.city ? null : context
  );
  const geographicallyPreferred = preferContextCountry(
    preferGeographicMatches(query, unique, rankedGeography.city),
    rankedGeography,
    query,
  );
  const ranked = rankCandidates(query, geographicallyPreferred, rankingContext, rankedGeography);
  if (ranked.length === 0) {
    return {
      location: { ...emptyResolvedLocation(field, query), status: "not_found" },
      assumption: null,
      clarification: `I couldn't find "${query}". Could you try a more specific name or address?`,
    };
  }
  const allowAutoSelect = options.allowAutoSelect !== false;
  const insignificant = ranked.length > 1 && ranked.every((candidate) =>
    areNearDuplicates(ranked[0]!.location, candidate.location),
  );
  const sameNameBranches = ranked.length > 1 && ranked.every((candidate) =>
    (candidate.location.name ?? candidate.location.label) === (ranked[0]!.location.name ?? ranked[0]!.location.label),
  );
  const clusteredBranches = ranked.every((candidate) =>
    distanceMeters(ranked[0]!.location, candidate.location) <= 800,
  );
  const localMatches = rankedGeography.city
    ? ranked.filter((candidate) => candidate.location.city && candidate.location.city.toLocaleLowerCase() === rankedGeography.city!.toLocaleLowerCase())
    : [];
  if (allowAutoSelect && localMatches.length === 1 && queryCoverage(query, localMatches[0]!.location) >= 0.75) {
    return {
      location: resolvedFromCandidate(field, query, localMatches[0]!, ranked),
      assumption: ranked.length > 1 ? `I'll use ${displayName(localMatches[0]!.location)}.` : null,
      clarification: null,
    };
  }
  if (allowAutoSelect && !(sameNameBranches && !clusteredBranches) && shouldAutoSelect(ranked, query)) {
    const chosen = ranked[0]!;
    return {
      location: resolvedFromCandidate(field, query, chosen, ranked),
      assumption: ranked.length > 1 ? `I'll use ${displayName(chosen.location)}.` : null,
      clarification: null,
    };
  }
  if (!allowAutoSelect && ranked.length === 1 && queryCoverage(query, ranked[0]!.location) >= 0.75 && unmatchedNameTokens(query, ranked[0]!.location).length === 0) {
    return {
      location: resolvedFromCandidate(field, query, ranked[0]!, ranked),
      assumption: null,
      clarification: null,
    };
  }
  if (!allowAutoSelect && insignificant) {
    return {
      location: resolvedFromCandidate(field, query, ranked[0]!, ranked),
      assumption: `I'll use ${displayName(ranked[0]!.location)}.`,
      clarification: null,
    };
  }
  const repeated = Boolean(
    pendingClarification?.field === field &&
    pendingClarification.kind === "location_choice" &&
    pendingClarification.askedCount >= 1,
  );
  const question = clarificationForCandidates(field, query, ranked, {
    offerClosest: options.offerClosest !== false,
    unresolved: repeated && !allowAutoSelect,
  });
  if (allowAutoSelect && pendingClarification?.key === `location_choice:${field}:${question}` && pendingClarification.askedCount >= 1) {
    const chosen = ranked[0]!;
    if (queryCoverage(query, chosen.location) === 0 && ranked.length === 1) {
      return {
        location: { ...emptyResolvedLocation(field, query), status: "not_found" },
        assumption: null,
        clarification: `I couldn't find "${query}". Could you try a more specific name or address?`,
      };
    }
    return {
      location: resolvedFromCandidate(field, query, chosen, ranked),
      assumption: `I'll use ${displayName(chosen.location)}.`,
      clarification: null,
    };
  }
  return {
    location: {
      field,
      query,
      status: "ambiguous",
      candidates: ranked,
      selectedCandidateId: null,
      selected: null,
    },
    assumption: null,
    clarification: question,
  };
}

async function searchNearby(
  runtime: ToolRuntime,
  query: string,
  point: Coordinate,
): Promise<LocationResult[]> {
  const result = await executeTool(runtime, "search_nearby_places", {
    query,
    latitude: point.latitude,
    longitude: point.longitude,
    limit: 5,
  });
  return asCandidates(result);
}

async function computeRoute(
  runtime: ToolRuntime,
  origin: LocationResult,
  destination: LocationResult,
  waypoints: LocationResult[],
): Promise<ComputedRoute | null> {
  const result = await executeTool(runtime, "compute_route", {
    origin: { latitude: origin.latitude, longitude: origin.longitude },
    destination: { latitude: destination.latitude, longitude: destination.longitude },
    waypoints: waypoints.map((waypoint) => ({
      latitude: waypoint.latitude,
      longitude: waypoint.longitude,
    })),
  });
  if (result.success) return asRoute(result);
  if (result.error.retryable) {
    const retried = await executeTool(runtime, "compute_route", {
      origin: { latitude: origin.latitude, longitude: origin.longitude },
      destination: { latitude: destination.latitude, longitude: destination.longitude },
      waypoints: waypoints.map((waypoint) => ({
        latitude: waypoint.latitude,
        longitude: waypoint.longitude,
      })),
    });
    return asRoute(retried);
  }
  return null;
}

async function resolvePlaceSearch(
  runtime: ToolRuntime,
  search: PlaceSearch,
  origin: LocationResult,
  destination: LocationResult | null,
  existingWaypoints: LocationResult[],
): Promise<{ selected: LocationResult; assumption: string } | { clarification: string }> {
  if (search.mode === "nearby" || destination === null) {
    const candidates = rankCandidates(
      search.query,
      await searchNearby(runtime, search.query, origin),
      origin,
    );
    const chosen = pickDelegatedCandidate(candidates, "closest");
    if (!chosen) {
      return { clarification: `I couldn't find a ${search.query} near the starting point.` };
    }
    return {
      selected: chosen.location,
      assumption: `I'll use ${displayName(chosen.location)}.`,
    };
  }

  const baseRoute = await computeRoute(runtime, origin, destination, existingWaypoints);
  if (!baseRoute) {
    return { clarification: "I couldn't calculate the route needed to search along the way." };
  }
  const samples = sampleRoutePoints(baseRoute, 3);
  const unique = new Map<string, LocationResult>();
  for (const sample of samples) {
    for (const candidate of await searchNearby(runtime, search.query, sample)) {
      unique.set(candidate.id, candidate);
    }
  }
  const ranked = rankCandidates(search.query, [...unique.values()], origin);
  if (ranked.length === 0) {
    return { clarification: `I couldn't find a ${search.query} along the route.` };
  }

  let best: { candidate: StoredCandidate; extraDistance: number; route: ComputedRoute } | null = null;
  for (const candidate of ranked.slice(0, MAX_ALONG_ROUTE_EVALUATIONS)) {
    const route = await computeRoute(runtime, origin, destination, [
      ...existingWaypoints,
      candidate.location,
    ]);
    if (!route) continue;
    const extraDistance = route.distanceMeters - baseRoute.distanceMeters;
    if (!best || extraDistance < best.extraDistance) {
      best = { candidate, extraDistance, route };
    }
  }
  if (!best) {
    return { clarification: `I found possible ${search.query} stops, but none produced a usable route.` };
  }
  return {
    selected: best.candidate.location,
    assumption: `I'll stop at ${displayName(best.candidate.location)}.`,
  };
}

export function buildProposal(
  previous: TripProposal | null,
  origin: LocationResult,
  destination: LocationResult,
  waypoints: LocationResult[],
  route: ComputedRoute,
  intent: StructuredTripIntent,
  assumptions: string[],
  explanation: string,
): TripProposal {
  const stop = (location: LocationResult, minutes: number | null) => ({
    ...location,
    estimatedStopDurationSeconds: (minutes ?? 0) * 60,
  });
  return {
    proposalId: previous?.proposalId ?? randomUUID(),
    revision: (previous?.revision ?? 0) + 1,
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    origin: stop(origin, null),
    destination: stop(destination, null),
    waypoints: waypoints.map((location, index) =>
      stop(location, intent.waypoints[index]?.stopDurationMinutes ?? null),
    ),
    route,
    totalDistanceMeters: route.distanceMeters,
    estimatedDrivingDurationSeconds: route.durationSeconds,
    estimatedStopDurationSeconds: intent.waypoints.reduce(
      (sum, waypoint) => sum + (waypoint.stopDurationMinutes ?? 0) * 60,
      0,
    ),
    assumptions,
    unresolvedConstraints: unresolvedConstraints(intent),
    explanation,
  };
}

export class TripPlanner {
  async plan(request: PlannerRequest): Promise<PlannerResult> {
    const runtime: ToolRuntime = {
      userId: request.userId,
      deadline: Date.now() + PLANNING_DEADLINE_MS,
      traces: [],
      plan: [],
      cache: [...request.state.toolCache],
      failedCalls: new Map(),
      newCalls: 0,
      reusedCalls: 0,
    };
    const assumptions: string[] = [];
    let locations = request.state.locations.filter((location) => {
      const matchesIntent = tripFields(request.tripIntent).some(
        (field) => field.field === location.field && field.query === location.query,
      );
      const keepsGpsOrigin =
        location.field === "origin" && location.selected?.resultType === "gps";
      return matchesIntent || keepsGpsOrigin;
    });
    let currentLocation = request.state.currentLocation;
    let currentLocationStatus = request.state.currentLocationStatus;
    let currentLocationCapturedAt = request.state.currentLocationCapturedAt;
    let pendingClarification = request.state.pendingClarification;

    if (request.currentLocation) {
      currentLocation = await labelCurrentLocation(gpsLocation(request.currentLocation));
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
          return {
            ...resultBase(request, runtime),
            proposal: null,
            clarificationQuestion: question,
            explanation: question,
            locationRequest: null,
            locations,
            pendingClarification,
            currentLocation,
            currentLocationStatus,
            currentLocationCapturedAt,
            lastClarificationKey: pendingClarification.key,
            assumptions,
          };
        }
        const question = "I need your current location to start from where you are.";
        pendingClarification = pending("current_location", "origin", question, pendingClarification);
        return {
          ...resultBase(request, runtime),
          proposal: null,
          clarificationQuestion: null,
          explanation: question,
          locationRequest: { purpose: "origin" },
          locations,
          pendingClarification,
          currentLocation,
          currentLocationStatus: "requested",
          currentLocationCapturedAt,
          lastClarificationKey: pendingClarification.key,
          assumptions,
        };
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

    if (!request.tripIntent.destination && request.extraction.placeSearch?.role !== "destination") {
      const question = "Where would you like to go?";
      pendingClarification = pending("missing_destination", "destination", question, pendingClarification);
      return {
        ...resultBase(request, runtime),
        proposal: null,
        clarificationQuestion: question,
        explanation: question,
        locationRequest: null,
        locations,
        pendingClarification,
        currentLocation,
        currentLocationStatus,
        currentLocationCapturedAt,
        lastClarificationKey: pendingClarification.key,
        assumptions,
      };
    }

    const context = contextCoordinate(locations, currentLocation);
    const inferredSearch = request.extraction.placeSearch ?? inferPlaceSearch(request.tripIntent);
    const placeSearch = inferredSearch && !alreadyResolvedSearch(inferredSearch, locations, request.tripIntent)
      ? inferredSearch
      : null;
    const fields = tripFields(request.tripIntent).filter((field) => {
      if (field.field === "origin" && needsCurrentLocation) return false;
      if (placeSearch?.role === "destination" && field.field === "destination") return false;
      if (placeSearch?.role === "waypoint" && field.query === placeSearch.query) return false;
      return field.query.trim().length >= 2;
    });

    for (const field of fields) {
      const previous = findLocation(request.state.locations, field.field);
      const reusable = previous && previous.query === field.query ? previous : undefined;
      const resolved = await resolveNamedLocation(
        runtime,
        field.field,
        field.query,
        reusable,
        field.field === "origin" ? currentLocation : contextCoordinate(locations, currentLocation),
        geographicContext(locations, currentLocation, field.field),
        request.extraction,
        request.message,
        pendingClarification,
        field.field === "origin"
          ? request.tripIntent.destination?.text ?? null
          : request.tripIntent.origin?.text ?? null,
      );
      locations = upsertLocation(locations, resolved.location);
      if (resolved.assumption) assumptions.push(resolved.assumption);
      if (resolved.clarification) {
        const kind = resolved.location.status === "not_found" ? "location_not_found" : "location_choice";
        pendingClarification = pending(kind, field.field, resolved.clarification, pendingClarification);
        if (pendingClarification.askedCount >= 2 && resolved.location.candidates.length > 0) {
          const chosen = resolved.location.candidates[0]!;
          locations = upsertLocation(
            locations,
            resolvedFromCandidate(field.field, field.query, chosen, resolved.location.candidates),
          );
          assumptions.push(`I'll use ${displayName(chosen.location)}.`);
          pendingClarification = null;
          continue;
        }
        return {
          ...resultBase(request, runtime),
          proposal: null,
          clarificationQuestion: resolved.clarification,
          explanation: resolved.clarification,
          locationRequest: null,
          locations,
          pendingClarification,
          currentLocation,
          currentLocationStatus,
          currentLocationCapturedAt,
          lastClarificationKey: pendingClarification.key,
          assumptions,
        };
      }
    }

    const origin = findLocation(locations, "origin")?.selected ?? null;
    let destination = findLocation(locations, "destination")?.selected ?? null;
    const waypointSlots: Array<LocationResult | null> = request.tripIntent.waypoints.map(
      (_, index) => findLocation(locations, `waypoint:${index}`)?.selected ?? null,
    );
    let waypointLocations = waypointSlots.filter((location): location is LocationResult => location !== null);

    if (!origin) {
      const question = "Where should I start?";
      pendingClarification = pending("missing_origin", "origin", question, pendingClarification);
      return {
        ...resultBase(request, runtime),
        proposal: null,
        clarificationQuestion: question,
        explanation: question,
        locationRequest: null,
        locations,
        pendingClarification,
        currentLocation,
        currentLocationStatus,
        currentLocationCapturedAt,
        lastClarificationKey: pendingClarification.key,
        assumptions,
      };
    }

    if (placeSearch) {
      const searched = await resolvePlaceSearch(
        runtime,
        placeSearch,
        origin,
        destination,
        waypointLocations,
      );
      if ("clarification" in searched) {
        pendingClarification = pending("location_not_found", placeSearch.role === "destination" ? "destination" : "waypoint:0", searched.clarification, pendingClarification);
        return {
          ...resultBase(request, runtime),
          proposal: null,
          clarificationQuestion: searched.clarification,
          explanation: searched.clarification,
          locationRequest: null,
          locations,
          pendingClarification,
          currentLocation,
          currentLocationStatus,
          currentLocationCapturedAt,
          lastClarificationKey: pendingClarification.key,
          assumptions,
        };
      }
      assumptions.push(searched.assumption);
      if (placeSearch.role === "destination") {
        destination = searched.selected;
        locations = upsertLocation(locations, {
          field: "destination",
          query: placeSearch.query,
          status: "resolved",
          candidates: [{
            candidateId: searched.selected.id,
            rank: 1,
            location: searched.selected,
            score: 100,
            distanceMeters: null,
          }],
          selectedCandidateId: searched.selected.id,
          selected: searched.selected,
        });
      } else {
        const slotIndex = request.tripIntent.waypoints.findIndex((waypoint, index) =>
          waypoint.location.text === placeSearch.query && waypointSlots[index] === null,
        );
        if (slotIndex >= 0) {
          waypointSlots[slotIndex] = searched.selected;
        } else {
          waypointSlots.push(searched.selected);
        }
        const resolvedIndex = slotIndex >= 0 ? slotIndex : waypointSlots.length - 1;
        locations = upsertLocation(locations, {
          field: `waypoint:${resolvedIndex}`,
          query: placeSearch.query,
          status: "resolved",
          candidates: [{
            candidateId: searched.selected.id,
            rank: 1,
            location: searched.selected,
            score: 100,
            distanceMeters: null,
          }],
          selectedCandidateId: searched.selected.id,
          selected: searched.selected,
        });
      }
      waypointLocations = waypointSlots.filter((location): location is LocationResult => location !== null);
    }

    if (!destination) {
      const question = "Where would you like to go?";
      pendingClarification = pending("missing_destination", "destination", question, pendingClarification);
      return {
        ...resultBase(request, runtime),
        proposal: null,
        clarificationQuestion: question,
        explanation: question,
        locationRequest: null,
        locations,
        pendingClarification,
        currentLocation,
        currentLocationStatus,
        currentLocationCapturedAt,
        lastClarificationKey: pendingClarification.key,
        assumptions,
      };
    }

    const route = await computeRoute(runtime, origin, destination, waypointLocations);
    if (!route) {
      const explanation = "I couldn't calculate a route for those locations. You can continue planning manually in Directions.";
      return {
        ...resultBase(request, runtime),
        proposal: null,
        clarificationQuestion: null,
        explanation,
        locationRequest: null,
        locations,
        pendingClarification: null,
        currentLocation,
        currentLocationStatus,
        currentLocationCapturedAt,
        lastClarificationKey: null,
        assumptions,
      };
    }

    const explanation = waypointLocations.length > 0
      ? `Here's a route from ${displayName(origin)} to ${displayName(destination)} with ${waypointLocations.length === 1 ? "one stop" : `${waypointLocations.length} stops`}.`
      : `Here's a route from ${displayName(origin)} to ${displayName(destination)}.`;
    const proposal = buildProposal(
      request.state.proposal,
      origin,
      destination,
      waypointLocations,
      route,
      request.tripIntent,
      assumptions,
      explanation,
    );
    return {
      ...resultBase(request, runtime),
      proposal,
      clarificationQuestion: null,
      explanation,
      locationRequest: null,
      locations,
      pendingClarification: null,
      currentLocation,
      currentLocationStatus,
      currentLocationCapturedAt,
      lastClarificationKey: null,
      assumptions,
    };
  }
}

export const tripPlanner = new TripPlanner();
export type { CandidateSelection };
