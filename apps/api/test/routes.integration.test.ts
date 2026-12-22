import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import {
  RouteNotFoundError,
  RoutingProviderTimeoutError,
} from "../src/routes/geoapify-routing.provider.js";
import { routeService } from "../src/routes/routes.service.js";

const appOrigin = "http://localhost:5173";
const computedRoute = {
  geometry: {
    type: "MultiLineString" as const,
    coordinates: [
      [
        [-52.7322, 47.5724],
        [-52.7544, 47.5618],
      ],
    ],
  },
  distanceMeters: 4100,
  durationSeconds: 600,
  legs: [
    {
      distanceMeters: 4100,
      durationSeconds: 600,
      instructions: [
        {
          text: "Drive west on Elizabeth Avenue.",
          distanceMeters: 1200,
          durationSeconds: 180,
        },
      ],
    },
  ],
};

async function authenticatedAgent() {
  const agent = request.agent(app);
  await agent
    .post("/api/auth/register")
    .set("Origin", appOrigin)
    .send({
      name: "Route Test User",
      email: "routes@example.com",
      password: "correct-horse-battery-staple",
    })
    .expect(201);
  return agent;
}

beforeEach(() => {
  vi.spyOn(routeService, "compute").mockResolvedValue(computedRoute);
});

describe("route API integration", () => {
  it("requires a trusted authenticated request", async () => {
    await request(app).post("/api/routes/compute").send({}).expect(403);
    await request(app)
      .post("/api/routes/compute")
      .set("Origin", appOrigin)
      .send({})
      .expect(401);
    expect(routeService.compute).not.toHaveBeenCalled();
  });

  it("computes a single-destination route", async () => {
    const agent = await authenticatedAgent();
    const body = {
      origin: { latitude: 47.5724, longitude: -52.7322 },
      destination: { latitude: 47.5618, longitude: -52.7544 },
      waypoints: [],
    };
    const response = await agent
      .post("/api/routes/compute")
      .set("Origin", appOrigin)
      .send(body)
      .expect(200);

    expect(routeService.compute).toHaveBeenCalledWith(body);
    expect(response.body).toEqual({ route: computedRoute });
  });

  it("preserves multiple ordered intermediate stops", async () => {
    const agent = await authenticatedAgent();
    const body = {
      origin: { latitude: 47.57, longitude: -52.69 },
      destination: { latitude: 47.56, longitude: -52.75 },
      waypoints: [
        { latitude: 47.58, longitude: -52.71 },
        { latitude: 47.59, longitude: -52.73 },
      ],
    };
    await agent
      .post("/api/routes/compute")
      .set("Origin", appOrigin)
      .send(body)
      .expect(200);
    expect(routeService.compute).toHaveBeenCalledWith(body);
  });

  it("rejects invalid coordinates and excessive waypoints", async () => {
    const agent = await authenticatedAgent();
    await agent
      .post("/api/routes/compute")
      .set("Origin", appOrigin)
      .send({
        origin: { latitude: 91, longitude: -52 },
        destination: { latitude: 47, longitude: -52 },
        waypoints: [],
      })
      .expect(400);
    await agent
      .post("/api/routes/compute")
      .set("Origin", appOrigin)
      .send({
        origin: { latitude: 47, longitude: -52 },
        destination: { latitude: 48, longitude: -53 },
        waypoints: Array.from({ length: 9 }, () => ({
          latitude: 47,
          longitude: -52,
        })),
      })
      .expect(400);
  });

  it("rate limits repeated route calculations", async () => {
    const agent = await authenticatedAgent();
    const body = {
      origin: { latitude: 47, longitude: -52 },
      destination: { latitude: 48, longitude: -53 },
      waypoints: [],
    };
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await agent
        .post("/api/routes/compute")
        .set("Origin", appOrigin)
        .send(body)
        .expect(200);
    }
    const response = await agent
      .post("/api/routes/compute")
      .set("Origin", appOrigin)
      .send(body)
      .expect(429);
    expect(response.body).toEqual({ error: "Too many route requests" });
  });

  it.each([
    [new RouteNotFoundError("secret"), 404, "No route was found"],
    [
      new RoutingProviderTimeoutError("secret"),
      504,
      "Route calculation timed out",
    ],
    [new Error("credential=secret"), 503, "temporarily unavailable"],
  ])("returns safe routing failures", async (error, status, message) => {
    vi.mocked(routeService.compute).mockRejectedValue(error);
    const agent = await authenticatedAgent();
    const response = await agent
      .post("/api/routes/compute")
      .set("Origin", appOrigin)
      .send({
        origin: { latitude: 47, longitude: -52 },
        destination: { latitude: 48, longitude: -53 },
        waypoints: [],
      })
      .expect(status);
    expect(response.body.error).toContain(message);
    expect(response.text).not.toContain("secret");
  });
});
