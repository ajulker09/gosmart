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
