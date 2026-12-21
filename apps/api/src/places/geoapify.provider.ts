import type { LocationResult } from "@gosmart/shared";
import type { PlaceProvider, SearchOptions } from "./places.types.js";

const GEOAPIFY_BASE_URL = "https://api.geoapify.com/v1/geocode";
const DEFAULT_TIMEOUT_MS = 5_000;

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
}

interface GeoapifyResponse {
  results?: unknown;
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
  ] as const) {
    const stringValue = optionalString(raw);
    if (stringValue) normalized[key] = stringValue;
  }

  return normalized;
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

  async reverseGeocode(latitude: number, longitude: number) {
    const results = await this.request("reverse", {
      lat: String(latitude),
      limit: "1",
      lon: String(longitude),
    });
    return results[0] ?? null;
  }

  private search(path: string, query: string, options: SearchOptions) {
    const parameters: Record<string, string> = {
      limit: String(options.limit),
      text: query,
    };
    if (options.proximity) {
      parameters.bias = `proximity:${options.proximity.longitude},${options.proximity.latitude}`;
    }
    return this.request(path, parameters);
  }

  private async request(path: string, parameters: Record<string, string>) {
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
        signal: AbortSignal.timeout(this.timeoutMs),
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

export const geoapifyProvider = new GeoapifyProvider();
