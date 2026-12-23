import { describe, expect, it, vi } from "vitest";
import {
  GeoapifyProvider,
  PlaceProviderTimeoutError,
  PlaceProviderUnavailableError,
} from "../src/places/geoapify.provider.js";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    status,
  });
}

describe("GeoapifyProvider", () => {
  it("normalizes autocomplete results and keeps the API key server-side", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        results: [
          {
            place_id: "place-1",
            formatted: "Memorial University, St. John's, NL, Canada",
            lat: 47.5724,
            lon: -52.7322,
            result_type: "amenity",
            name: "Memorial University",
            city: "St. John's",
            state: "Newfoundland and Labrador",
            country: "Canada",
          },
          { formatted: "Invalid coordinates", lat: "47", lon: -52 },
        ],
      }),
    );
    const provider = new GeoapifyProvider(
      () => "server-secret",
      fetchMock,
      100,
    );

    const results = await provider.autocomplete("Memorial", {
      limit: 5,
      proximity: { latitude: 47.5615, longitude: -52.7126 },
    });

    expect(results).toEqual([
      {
        id: "place-1",
        label: "Memorial University, St. John's, NL, Canada",
        latitude: 47.5724,
        longitude: -52.7322,
        resultType: "amenity",
        name: "Memorial University",
        city: "St. John's",
        state: "Newfoundland and Labrador",
        country: "Canada",
      },
    ]);
    const requestedUrl = fetchMock.mock.calls[0]?.[0];
    expect(requestedUrl).toBeInstanceOf(URL);
    const url = requestedUrl as URL;
    expect(url.pathname).toBe("/v1/geocode/autocomplete");
    expect(url.searchParams.get("text")).toBe("Memorial");
    expect(url.searchParams.get("bias")).toBe(
      "proximity:-52.7126,47.5615",
    );
    expect(url.searchParams.get("apiKey")).toBe("server-secret");
    expect(JSON.stringify(results)).not.toContain("server-secret");
  });

  it("searches nearby categories through the Geoapify Places API", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        features: [
          {
            properties: {
              place_id: "cafe-1",
              formatted: "Corner Cafe, Example City",
              lat: 45.5,
              lon: -73.57,
              name: "Corner Cafe",
              city: "Example City",
              result_type: "amenity",
            },
          },
        ],
      }),
    );
    const provider = new GeoapifyProvider(() => "server-secret", fetchMock, 100);
    const results = await provider.searchNearbyPlaces("coffee shop", {
      limit: 5,
      proximity: { latitude: 45.5, longitude: -73.57 },
    });
    expect(results[0]?.id).toBe("cafe-1");
    const url = fetchMock.mock.calls[0]?.[0] as URL;
    expect(url.pathname).toBe("/v2/places");
    expect(url.searchParams.get("categories")).toBe("catering.cafe");
    expect(url.searchParams.get("apiKey")).toBe("server-secret");
  });

  it("searches shopping malls through the Places API and keeps local results", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        features: [
          {
            properties: {
              place_id: "mall-1",
              formatted: "Kingsway Mall, Edmonton",
              lat: 53.56,
              lon: -113.5,
              name: "Kingsway Mall",
              city: "Edmonton",
              result_type: "amenity",
            },
          },
        ],
      }),
    );
    const provider = new GeoapifyProvider(() => "server-secret", fetchMock, 100);
    const results = await provider.searchNearbyPlaces("the mall", {
      limit: 5,
      proximity: { latitude: 53.54, longitude: -113.49 },
    });
    expect(results[0]?.id).toBe("mall-1");
    expect((fetchMock.mock.calls[0]?.[0] as URL).searchParams.get("categories")).toBe(
      "commercial.shopping_mall",
    );
  });

  it("uses biased autocomplete for named nearby businesses and drops distant cities", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        results: [
          {
            place_id: "city-mall",
            formatted: "Mall, India",
            lat: 29.97,
            lon: 78.56,
            result_type: "city",
            name: "Mall",
            country: "India",
          },
          {
            place_id: "local-starbucks",
            formatted: "Starbucks, Edmonton",
            lat: 53.546,
            lon: -113.50,
            result_type: "amenity",
            name: "Starbucks",
            city: "Edmonton",
            country: "Canada",
          },
          {
            place_id: "distant-starbucks",
            formatted: "Starbucks, Lansing",
            lat: 42.73,
            lon: -84.54,
            result_type: "amenity",
            name: "Starbucks",
            city: "Lansing",
            country: "United States",
          },
        ],
      }),
    );
    const provider = new GeoapifyProvider(() => "server-secret", fetchMock, 100);
    const results = await provider.searchNearbyPlaces("Starbucks", {
      limit: 5,
      proximity: { latitude: 53.54, longitude: -113.49 },
    });
    expect(results.map((result) => result.id)).toEqual(["local-starbucks"]);
    expect((fetchMock.mock.calls[0]?.[0] as URL).pathname).toBe("/v1/geocode/autocomplete");
  });

  it("supports forward and reverse geocoding with empty reverse results", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ results: [] }))
      .mockResolvedValueOnce(jsonResponse({ results: [] }));
    const provider = new GeoapifyProvider(() => "key", fetchMock, 100);

    await expect(
      provider.forwardGeocode("Avalon Mall", { limit: 3 }),
    ).resolves.toEqual([]);
    await expect(provider.reverseGeocode(47.56, -52.71)).resolves.toBeNull();

    expect((fetchMock.mock.calls[0]?.[0] as URL).pathname).toBe(
      "/v1/geocode/search",
    );
    expect((fetchMock.mock.calls[1]?.[0] as URL).pathname).toBe(
      "/v1/geocode/reverse",
    );
  });

  it("converts timeouts and provider failures into typed safe errors", async () => {
    const timeoutFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new DOMException("secret timeout detail", "TimeoutError"));
    const failedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ secret: "provider detail" }, 401));

    await expect(
      new GeoapifyProvider(() => "key", timeoutFetch, 100).autocomplete(
        "test",
        { limit: 5 },
      ),
    ).rejects.toBeInstanceOf(PlaceProviderTimeoutError);
    await expect(
      new GeoapifyProvider(() => "key", failedFetch, 100).autocomplete(
        "test",
        { limit: 5 },
      ),
    ).rejects.toBeInstanceOf(PlaceProviderUnavailableError);
    await expect(
      new GeoapifyProvider(() => undefined, failedFetch, 100).autocomplete(
        "test",
        { limit: 5 },
      ),
    ).rejects.toBeInstanceOf(PlaceProviderUnavailableError);
  });
});
