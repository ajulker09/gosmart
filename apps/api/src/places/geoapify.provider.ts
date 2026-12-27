import type { LocationResult } from "@gosmart/shared";
import { categoryForQuery, isGenericCategoryQuery } from "./place-categories.js";
import type { PlaceProvider, SearchOptions } from "./places.types.js";

const GEOAPIFY_BASE_URL = "https://api.geoapify.com/v1/geocode";
const GEOAPIFY_PLACES_URL = "https://api.geoapify.com/v2/places";
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_NEARBY_RADIUS_METERS = 20_000;

export class PlaceProviderUnavailableError extends Error {}
export class PlaceProviderTimeoutError extends Error {}

interface GeoapifyResult {
  place_id?: unknown;
  formatted?: unknown;
  lat?: unknown;
  lon?: unknown;
  result_type?: unknown;
  name?: unknown;
  address_line1?: unknown;
  address_line2?: unknown;
  city?: unknown;
  state?: unknown;
  country?: unknown;
  postcode?: unknown;
  opening_hours?: unknown;
  wheelchair?: unknown;
  timezone?: unknown;
  facilities?: unknown;
}

interface GeoapifyResponse {
  results?: unknown;
}

interface GeoapifyPlaceFeature {
  properties?: GeoapifyResult;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeResult(value: unknown): LocationResult | null {
  if (typeof value !== "object" || value === null) return null;
  const result = value as GeoapifyResult;
  if (
    typeof result.lat !== "number" ||
    !Number.isFinite(result.lat) ||
    result.lat < -90 ||
    result.lat > 90 ||
    typeof result.lon !== "number" ||
    !Number.isFinite(result.lon) ||
    result.lon < -180 ||
    result.lon > 180
  ) {
    return null;
  }

  const label = optionalString(result.formatted);
  if (!label) return null;

  const normalized: LocationResult = {
    id:
      optionalString(result.place_id) ??
      `${result.lat.toFixed(6)},${result.lon.toFixed(6)}`,
    label,
    latitude: result.lat,
    longitude: result.lon,
    resultType: optionalString(result.result_type) ?? "unknown",
  };

  for (const [key, raw] of [
    ["name", result.name],
    ["addressLine1", result.address_line1],
    ["addressLine2", result.address_line2],
    ["city", result.city],
    ["state", result.state],
    ["country", result.country],
    ["postcode", result.postcode],
    ["openingHours", result.opening_hours],
  ] as const) {
    const stringValue = optionalString(raw);
    if (stringValue) normalized[key] = stringValue;
  }

  const wheelchair = optionalString(result.wheelchair) ?? facilityWheelchair(result.facilities);
  if (wheelchair) normalized.wheelchair = wheelchair;
  const timezone = timezoneName(result.timezone);
  if (timezone) normalized.timezone = timezone;

  return normalized;
}

function facilityWheelchair(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const facilities = value as Record<string, unknown>;
  if (typeof facilities.wheelchair === "boolean") return facilities.wheelchair ? "yes" : "no";
  return optionalString(facilities.wheelchair) ?? optionalString(facilities.wheelchair_access);
}

function timezoneName(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "object" && value !== null && "name" in value) {
    return optionalString((value as { name?: unknown }).name);
  }
  return undefined;
}

export class GeoapifyProvider implements PlaceProvider {
  constructor(
    private readonly apiKey: () => string | undefined = () =>
      process.env.GEOAPIFY_API_KEY,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {}

  autocomplete(query: string, options: SearchOptions) {
    return this.search("autocomplete", query, options);
  }

  forwardGeocode(query: string, options: SearchOptions) {
    return this.search("search", query, options);
  }

  async reverseGeocode(latitude: number, longitude: number, signal?: AbortSignal) {
    const results = await this.request("reverse", {
      lat: String(latitude),
      limit: "1",
      lon: String(longitude),
    }, signal);
    return results[0] ?? null;
  }

  async searchNearbyPlaces(query: string, options: SearchOptions & { radiusMeters?: number }) {
    const radiusMeters = options.radiusMeters ?? DEFAULT_NEARBY_RADIUS_METERS;
    const { proximity } = options;
    if (!proximity || !(Math.abs(proximity.latitude) <= 90 && Math.abs(proximity.longitude) <= 180)
      || !Number.isInteger(radiusMeters) || radiusMeters < 1 || radiusMeters > 50_000) {
      throw new PlaceProviderUnavailableError();
    }
    const category = categoryForQuery(query);
    if (category && isGenericCategoryQuery(query)) {
      try {
        const places = await this.placesSearch(category, options, radiusMeters);
        return localPlaceCandidates(places, proximity, radiusMeters, options.limit);
      } catch (error) {
        if (!(error instanceof PlaceProviderUnavailableError) && !(error instanceof PlaceProviderTimeoutError)) {
          throw error;
        }
      }
    }

    options.signal?.throwIfAborted();
    const bounded = { ...options, radiusMeters };
    const searched = localPlaceCandidates(await this.autocomplete(query, bounded), proximity, radiusMeters, options.limit);
    if (searched.length) return searched;
    options.signal?.throwIfAborted();
    return localPlaceCandidates(await this.forwardGeocode(query, bounded), proximity, radiusMeters, options.limit);
  }

  private search(path: string, query: string, options: SearchOptions & { radiusMeters?: number }) {
    const parameters: Record<string, string> = {
      limit: String(options.limit),
      text: query,
    };
    if (options.proximity) {
      parameters.bias = `proximity:${options.proximity.longitude},${options.proximity.latitude}`;
      if (options.radiusMeters) {
        parameters.filter = `circle:${options.proximity.longitude},${options.proximity.latitude},${options.radiusMeters}`;
      }
    }
    return this.request(path, parameters, options.signal);
  }

  private async placesSearch(
    category: string,
    options: SearchOptions,
    radiusMeters: number,
  ): Promise<LocationResult[]> {
    const apiKey = this.apiKey()?.trim();
    if (!apiKey) throw new PlaceProviderUnavailableError();
    if (!options.proximity) return [];

    const url = new URL(GEOAPIFY_PLACES_URL);
    url.searchParams.set("categories", category);
    url.searchParams.set(
      "filter",
      `circle:${options.proximity.longitude},${options.proximity.latitude},${radiusMeters}`,
    );
    url.searchParams.set(
      "bias",
      `proximity:${options.proximity.longitude},${options.proximity.latitude}`,
    );
    url.searchParams.set("limit", String(options.limit));
    url.searchParams.set("apiKey", apiKey);

    try {
      const response = await this.fetchImplementation(url, {
        headers: { Accept: "application/json" },
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) throw new PlaceProviderUnavailableError();
      const body = (await response.json()) as { features?: unknown };
      if (!Array.isArray(body.features)) throw new PlaceProviderUnavailableError();
      return body.features
        .map((feature) => {
          if (typeof feature !== "object" || feature === null) return null;
          return normalizeResult((feature as GeoapifyPlaceFeature).properties);
        })
        .filter((result): result is LocationResult => result !== null);
    } catch (error) {
      if (error instanceof PlaceProviderUnavailableError) throw error;
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new PlaceProviderTimeoutError();
      }
      throw new PlaceProviderUnavailableError();
    }
  }

  private async request(path: string, parameters: Record<string, string>, signal?: AbortSignal) {
    const apiKey = this.apiKey()?.trim();
    if (!apiKey) throw new PlaceProviderUnavailableError();

    const url = new URL(`${GEOAPIFY_BASE_URL}/${path}`);
    for (const [key, value] of Object.entries({
      ...parameters,
      apiKey,
      format: "json",
      lang: "en",
    })) {
      url.searchParams.set(key, value);
    }

    try {
      const response = await this.fetchImplementation(url, {
        headers: { Accept: "application/json" },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) throw new PlaceProviderUnavailableError();

      const body = (await response.json()) as GeoapifyResponse;
      if (!Array.isArray(body.results)) throw new PlaceProviderUnavailableError();
      return body.results
        .map(normalizeResult)
        .filter((result): result is LocationResult => result !== null);
    } catch (error) {
      if (error instanceof PlaceProviderUnavailableError) throw error;
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new PlaceProviderTimeoutError();
      }
      throw new PlaceProviderUnavailableError();
    }
  }
}

const ADMINISTRATIVE_RESULT_TYPES = new Set(["city", "county", "state", "country", "suburb", "postcode"]);

function localPlaceCandidates(
  candidates: LocationResult[],
  proximity: { latitude: number; longitude: number },
  radiusMeters: number,
  limit: number,
): LocationResult[] {
  return candidates
    .filter((candidate) => !ADMINISTRATIVE_RESULT_TYPES.has(candidate.resultType))
    .filter((candidate) => distanceMeters(proximity, candidate) <= radiusMeters)
    .sort((a, b) => distanceMeters(proximity, a) - distanceMeters(proximity, b))
    .slice(0, limit);
}

function distanceMeters(
  first: { latitude: number; longitude: number },
  second: { latitude: number; longitude: number },
): number {
  const earthRadius = 6_371_008.8;
  const toRadians = (value: number) => (value * Math.PI) / 180;
  const latitudeDelta = toRadians(second.latitude - first.latitude);
  const longitudeDelta = toRadians(second.longitude - first.longitude);
  const firstLatitude = toRadians(first.latitude);
  const secondLatitude = toRadians(second.latitude);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(firstLatitude) * Math.cos(secondLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(haversine)));
}

export const geoapifyProvider = new GeoapifyProvider();
