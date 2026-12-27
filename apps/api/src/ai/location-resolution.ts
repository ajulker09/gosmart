import type { LocationResult } from "@gosmart/shared";
import type { CandidateSelection } from "./ai.schemas.js";

export type LocationField = "origin" | "destination" | `waypoint:${number}`;
export type LocationResolutionStatus =
  | "unresolved"
  | "ambiguous"
  | "resolved"
  | "not_found";

export interface StoredCandidate {
  candidateId: string;
  rank: number;
  location: LocationResult;
  score: number;
  distanceMeters: number | null;
}

export interface ResolvedLocation {
  field: LocationField;
  query: string;
  status: LocationResolutionStatus;
  candidates: StoredCandidate[];
  selectedCandidateId: string | null;
  selected: LocationResult | null;
}

export interface PendingClarification {
  kind:
    | "location_choice"
    | "missing_origin"
    | "missing_destination"
    | "location_not_found"
    | "current_location";
  field: LocationField | null;
  question: string;
  askedCount: number;
  key: string;
}

export interface Coordinate {
  latitude: number;
  longitude: number;
}

export interface GeographicContext {
  coordinate: Coordinate | null;
  city: string | null;
  state: string | null;
  country: string | null;
}

const EARTH_RADIUS_METERS = 6_371_008.8;
const NEAR_DUPLICATE_METERS = 150;
const CURRENT_LOCATION_QUERIES = new Set([
  "here",
  "from here",
  "my location",
  "current location",
  "my current location",
  "my position",
  "current position",
  "where i am",
  "where i'm at",
  "where i am now",
  "this location",
  "my gps",
  "gps location",
  "use my location",
  "use my current location",
  "start from where i am",
  "start from here",
]);

function degreesToRadians(value: number): number {
  return (value * Math.PI) / 180;
}

export function distanceMeters(first: Coordinate, second: Coordinate): number {
  const latitudeDelta = degreesToRadians(second.latitude - first.latitude);
  const longitudeDelta = degreesToRadians(second.longitude - first.longitude);
  const firstLatitude = degreesToRadians(first.latitude);
  const secondLatitude = degreesToRadians(second.latitude);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(firstLatitude) *
      Math.cos(secondLatitude) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(haversine)));
}

export function normalizeText(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ");
}

export function isCurrentLocationQuery(text: string): boolean {
  const value = normalizeText(text);
  if (CURRENT_LOCATION_QUERIES.has(value)) return true;
  return /^(use |start from |from )?(my |the )?(current )?(location|position|gps)$/.test(
    value,
  );
}

function tokens(value: string): string[] {
  return normalizeText(value)
    .split(" ")
    .filter((token) => token.length > 1);
}

function locationSearchText(location: LocationResult): string {
  return [
    location.name,
    location.label,
    location.addressLine1,
    location.addressLine2,
    location.city,
    location.state,
    location.country,
    location.postcode,
  ]
    .filter((value): value is string => Boolean(value))
    .join(" ");
}

export function cityNameEquals(city: string | null | undefined, value: string | null | undefined): boolean {
  const left = normalizeText(city ?? "");
  const right = normalizeText(value ?? "");
  return Boolean(left) && Boolean(right) && left === right;
}

export function queryCoverage(query: string, location: LocationResult): number {
  const queryTokens = tokens(query);
  if (queryTokens.length === 0) return 1;
  const haystack = normalizeText(locationSearchText(location));
  return queryTokens.filter((token) => haystack.includes(token)).length / queryTokens.length;
}

export function namedCityFromQuery(
  query: string,
  candidates: LocationResult[],
  contextCity: string | null,
): string | null {
  const normalizedQuery = normalizeText(query);
  if (contextCity && normalizedQuery.includes(normalizeText(contextCity))) {
    return contextCity;
  }
  const cities = [...new Set(
    candidates
      .map((candidate) => candidate.city)
      .filter((city): city is string => Boolean(city)),
  )].sort((first, second) => second.length - first.length);
  return cities.find((city) => normalizedQuery.includes(normalizeText(city))) ?? null;
}

export function candidateScore(
  query: string,
  location: LocationResult,
  context: Coordinate | null,
  geography: GeographicContext | null = null,
): { score: number; distanceMeters: number | null } {
  const queryTokens = tokens(query);
  const haystack = normalizeText(locationSearchText(location));
  const name = normalizeText(location.name ?? location.label);
  let score = 0;
  if (name === normalizeText(query) || haystack === normalizeText(query)) score += 40;
  if (name.includes(normalizeText(query)) || haystack.includes(normalizeText(query))) {
    score += 20;
  }
  for (const token of queryTokens) {
    if (haystack.includes(token)) score += 6;
    if (name.includes(token)) score += 4;
  }
  const distance = context ? distanceMeters(context, location) : null;
  if (distance !== null) {
    score += Math.max(0, 12 - distance / 15_000);
    if (distance > 80_000) score -= 36;
    if (distance > 300_000) score -= 24;
  }
  for (const token of queryTokens) {
    if (cityNameEquals(location.city, token)) score += 16;
  }
  if (geography?.city && cityNameEquals(location.city, geography.city)) score += 10;
  if (geography?.country && location.country) {
    score += normalizeText(location.country) === normalizeText(geography.country) ? 8 : -24;
  }
  score += Math.round(queryCoverage(query, location) * 12);
  if (location.resultType === "amenity" || location.resultType === "building") {
    score += 2;
  }
  if (location.resultType === "city" || location.resultType === "suburb") {
    score -= 8;
    if (tokens(query).length > 1) score -= 10;
  }
  return { score, distanceMeters: distance };
}

export function preferGeographicMatches(
  query: string,
  candidates: LocationResult[],
  contextCity: string | null,
): LocationResult[] {
  const namedCity = namedCityFromQuery(query, candidates, contextCity);
  if (!namedCity) return candidates;
  const matched = candidates.filter((candidate) => cityNameEquals(candidate.city, namedCity));
  return matched.length > 0 ? matched : candidates;
}

export function preferContextCountry(
  candidates: LocationResult[],
  geography: GeographicContext | null,
  query: string,
): LocationResult[] {
  if (!geography?.country) return candidates;
  const namedCity = namedCityFromQuery(query, candidates, geography.city);
  const queryUsesLocalCity = Boolean(
    namedCity && geography.city && cityNameEquals(namedCity, geography.city),
  );
  if (!queryUsesLocalCity) return candidates;
  const matched = candidates.filter((candidate) =>
    !candidate.country || normalizeText(candidate.country) === normalizeText(geography.country ?? ""),
  );
  return matched.length > 0 ? matched : candidates;
}

export function rankCandidates(
  query: string,
  locations: LocationResult[],
  context: Coordinate | null,
  geography: GeographicContext | null = null,
): StoredCandidate[] {
  return locations
    .map((location) => {
      const ranked = candidateScore(query, location, context, geography);
      return {
        candidateId: location.id,
        rank: 0,
        location,
        score: ranked.score,
        distanceMeters: ranked.distanceMeters,
      };
    })
    .sort((first, second) => second.score - first.score || (first.distanceMeters ?? Infinity) - (second.distanceMeters ?? Infinity))
    .map((candidate, index) => ({ ...candidate, rank: index + 1 }));
}

function similarText(first: string, second: string): boolean {
  const left = normalizeText(first);
  const right = normalizeText(second);
  return left === right || left.includes(right) || right.includes(left);
}

export function unmatchedNameTokens(query: string, location: LocationResult): string[] {
  const allowed = new Set([
    ...tokens(query),
    ...tokens(location.city ?? ""),
    ...tokens(location.state ?? ""),
    ...tokens(location.country ?? ""),
  ]);
  return tokens(location.name ?? "").filter((token) => !allowed.has(token));
}

export function areNearDuplicates(first: LocationResult, second: LocationResult): boolean {
  const close = distanceMeters(first, second) <= NEAR_DUPLICATE_METERS;
  const sameName = similarText(first.name ?? first.label, second.name ?? second.label);
  const sameAddress = similarText(first.label, second.label);
  return close && (sameName || sameAddress);
}

export function shouldAutoSelect(candidates: StoredCandidate[], query = ""): boolean {
  if (candidates.length === 0) return false;
  const [best, next] = candidates;
  if (!best) return false;
  const coverage = query ? queryCoverage(query, best.location) : 1;
  const specificQuery = tokens(query).length > 1;
  if (
    specificQuery &&
    (best.location.resultType === "city" || best.location.resultType === "suburb") &&
    coverage < 1
  ) {
    return false;
  }
  if (candidates.length === 1) {
    if (coverage === 0 && tokens(query).length > 0) return false;
    if (query && unmatchedNameTokens(query, best.location).length > 0) return false;
    return coverage >= 0.66 || !specificQuery;
  }
  if (candidates.every((candidate) => areNearDuplicates(best.location, candidate.location))) {
    return coverage >= 0.5 || !specificQuery;
  }
  const sameName = candidates.every((candidate) =>
    normalizeText(candidate.location.name ?? candidate.location.label) ===
    normalizeText(best.location.name ?? best.location.label),
  );
  const clustered = candidates.every(
    (candidate) => distanceMeters(best.location, candidate.location) <= 800,
  );
  if (sameName && clustered) return coverage >= 0.5 || !specificQuery;
  if (!next) return coverage >= 0.66 || !specificQuery;
  if (coverage < 0.75) return false;
  return best.score >= next.score + 18 && best.score >= 20;
}

function ordinalIndex(message: string, count: number): number | null {
  const value = normalizeText(message);
  const ordinals = ["first", "second", "third", "fourth", "fifth"];
  for (const [index, word] of ordinals.entries()) {
    if (index < count && (value.includes(`the ${word}`) || value === word || value.includes(`${word} one`))) {
      return index;
    }
  }
  const numbered = value.match(/\b(?:number |option |candidate )?([1-9]|10)\b/);
  if (numbered) {
    const index = Number(numbered[1]) - 1;
    if (index >= 0 && index < count) return index;
  }
  return null;
}

function textMatchIndex(candidates: StoredCandidate[], text: string): number | null {
  const query = normalizeText(text);
  if (!query) return null;
  const matches = candidates
    .map((candidate, index) => ({
      index,
      haystack: normalizeText(locationSearchText(candidate.location)),
    }))
    .filter(({ haystack }) => haystack.includes(query) || query.includes(haystack));
  if (matches.length === 1) return matches[0]!.index;
  const exact = matches.filter(({ haystack }) => haystack === query);
  if (exact.length === 1) return exact[0]!.index;
  const contained = candidates
    .map((candidate, index) => ({
      index,
      name: normalizeText(candidate.location.name ?? ""),
      address: normalizeText(candidate.location.addressLine1 ?? candidate.location.label),
    }))
    .filter(({ name, address }) =>
      (name.length > 2 && query.includes(name)) || (address.length > 5 && query.includes(address)),
    );
  if (contained.length === 1) return contained[0]!.index;
  return null;
}

export function matchStoredCandidate(
  candidates: StoredCandidate[],
  selection: CandidateSelection | null,
  message: string,
): StoredCandidate | "delegate" | "closest" | null {
  if (selection?.strategy === "delegate") return "delegate";
  if (selection?.strategy === "closest") return "closest";
  if (selection?.selectionText) {
    const index = textMatchIndex(candidates, selection.selectionText);
    if (index !== null) return candidates[index] ?? null;
  }
  if (selection?.candidateNumber) {
    return candidates[selection.candidateNumber - 1] ?? null;
  }
  const ordinal = ordinalIndex(message, candidates.length);
  if (ordinal !== null) return candidates[ordinal] ?? null;
  const fromMessage = textMatchIndex(candidates, message);
  if (fromMessage !== null) return candidates[fromMessage] ?? null;
  return null;
}

export function candidateMatchesText(candidate: StoredCandidate, text: string): boolean {
  return textMatchIndex([candidate], text) === 0;
}

export function dedupeCandidates(locations: LocationResult[]): LocationResult[] {
  const unique: LocationResult[] = [];
  for (const location of locations) {
    if (!unique.some((existing) => areNearDuplicates(existing, location))) unique.push(location);
  }
  return unique;
}

export function filterRelevantCandidates(query: string, locations: LocationResult[]): LocationResult[] {
  if (tokens(query).length <= 1) return locations;
  return locations.filter(location => {
    const geography = new Set(tokens([location.city, location.state, location.country].join(" ")));
    const requested = tokens(query).filter(token => !geography.has(token) && token !== "the" && token !== "an");
    const evidence = new Set(tokens(locationSearchText(location)));
    // A city or one shared landmark word alone is weak evidence.
    return requested.length === 0 || requested.every(token => evidence.has(token)) ||
      (requested.length >= 3 && requested.filter(token => evidence.has(token)).length / requested.length >= 0.75);
  });
}

export function queryMentionsCity(query: string | null | undefined, city: string | null | undefined): boolean {
  if (!query || !city) return false;
  return normalizeText(query).includes(normalizeText(city));
}

export function pickDelegatedCandidate(
  candidates: StoredCandidate[],
  strategy: "delegate" | "closest",
): StoredCandidate | null {
  if (candidates.length === 0) return null;
  if (strategy === "closest") {
    return [...candidates].sort(
      (first, second) =>
        (first.distanceMeters ?? Infinity) - (second.distanceMeters ?? Infinity),
    )[0] ?? null;
  }
  return candidates[0] ?? null;
}

export function clarificationForCandidates(
  field: LocationField,
  query: string,
  candidates: StoredCandidate[],
  options: { offerClosest?: boolean; unresolved?: boolean } = {},
): string {
  const label = field === "origin" ? "starting point" : field === "destination" ? "place" : "stop";
  const place = query.trim().replace(/^(the|a|an)\s+/i, "") || label;
  const closestOffer = options.offerClosest === false ? "" : " I can also choose the closest one.";
  if (options.unresolved) {
    return `I still need you to pick a ${place}, or tell me to choose one.${closestOffer}`;
  }
  if (candidates.length === 1) {
    return `I found one possible ${place}. Is this the one you meant?`;
  }
  return `Which ${place} would you prefer?${closestOffer}`;
}

export function displayName(location: LocationResult): string {
  return location.name ?? location.label;
}

export function emptyResolvedLocation(field: LocationField, query: string): ResolvedLocation {
  return {
    field,
    query,
    status: "unresolved",
    candidates: [],
    selectedCandidateId: null,
    selected: null,
  };
}

export function resolvedFromCandidate(
  field: LocationField,
  query: string,
  candidate: StoredCandidate,
  candidates: StoredCandidate[],
): ResolvedLocation {
  return {
    field,
    query,
    status: "resolved",
    candidates,
    selectedCandidateId: candidate.candidateId,
    selected: candidate.location,
  };
}
