import { describe, expect, it, vi } from "vitest";
import {
  GeoapifyRoutingProvider,
  RoutingProviderTimeoutError,
  RoutingProviderUnavailableError,
} from "../src/routes/geoapify-routing.provider.js";

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const providerRoute = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: {
        type: "MultiLineString",
        coordinates: [
          [
            [-52.7322, 47.5724],
            [-52.74, 47.568],
          ],
          [
            [-52.74, 47.568],
            [-52.7544, 47.5618],
          ],
        ],
      },
      properties: {
        distance: 4200,
        time: 620,
        legs: [
          {
            distance: 1800,
            time: 260,
            steps: [
              {
                distance: 600,
                time: 80,
                instruction: { text: "Drive west on Elizabeth Avenue." },
              },
            ],
          },
          {
            distance: 2400,
            time: 360,
            steps: [
              {
                distance: 900,
                time: 130,
                instruction: { text: "Turn left onto Kenmount Road." },
              },
              { distance: 0, time: 0 },
            ],
          },
        ],
      },
    },
  ],
};

describe("GeoapifyRoutingProvider", () => {
  it("preserves waypoint order and normalizes route geometry, legs, and instructions", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response(providerRoute));
    const provider = new GeoapifyRoutingProvider(() => "server-key", fetchMock, 100);

    const route = await provider.computeRoute([
      { latitude: 47.5724, longitude: -52.7322 },
      { latitude: 47.568, longitude: -52.74 },
      { latitude: 47.5618, longitude: -52.7544 },
    ]);

    expect(route).toEqual({
      geometry: providerRoute.features[0]?.geometry,
      distanceMeters: 4200,
      durationSeconds: 620,
      legs: [
        {
          distanceMeters: 1800,
          durationSeconds: 260,
          instructions: [
            {
              text: "Drive west on Elizabeth Avenue.",
              distanceMeters: 600,
              durationSeconds: 80,
            },
          ],
        },
        {
          distanceMeters: 2400,
          durationSeconds: 360,
          instructions: [
            {
              text: "Turn left onto Kenmount Road.",
              distanceMeters: 900,
              durationSeconds: 130,
            },
          ],
        },
      ],
    });
    const url = fetchMock.mock.calls[0]?.[0] as URL;
    expect(url.pathname).toBe("/v1/routing");
    expect(url.searchParams.get("waypoints")).toBe(
      "47.5724,-52.7322|47.568,-52.74|47.5618,-52.7544",
    );
    expect(url.searchParams.get("mode")).toBe("drive");
    expect(url.searchParams.get("details")).toBe("instruction_details");
    expect(url.searchParams.get("apiKey")).toBe("server-key");
    expect(JSON.stringify(route)).not.toContain("server-key");
  });

  it("rejects malformed provider responses safely", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ features: [{ secret: "provider detail" }] }));
    await expect(
      new GeoapifyRoutingProvider(() => "key", fetchMock, 100).computeRoute([
        { latitude: 47, longitude: -52 },
        { latitude: 48, longitude: -53 },
      ]),
    ).rejects.toBeInstanceOf(RoutingProviderUnavailableError);
  });

  it("classifies provider timeouts without exposing details", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new DOMException("secret detail", "TimeoutError"));
    await expect(
      new GeoapifyRoutingProvider(() => "key", fetchMock, 100).computeRoute([
        { latitude: 47, longitude: -52 },
        { latitude: 48, longitude: -53 },
      ]),
    ).rejects.toBeInstanceOf(RoutingProviderTimeoutError);
  });
});
