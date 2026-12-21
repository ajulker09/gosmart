import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import {
  geoapifyProvider,
  PlaceProviderTimeoutError,
} from "../src/places/geoapify.provider.js";

const appOrigin = "http://localhost:5173";
const testLocation = {
  id: "place-1",
  label: "Avalon Mall, St. John's, NL, Canada",
  latitude: 47.5618,
  longitude: -52.7544,
  resultType: "amenity",
  name: "Avalon Mall",
};

async function authenticatedAgent() {
  const agent = request.agent(app);
  await agent
    .post("/api/auth/register")
    .set("Origin", appOrigin)
    .send({
      name: "Place Search User",
      email: "places@example.com",
      password: "correct-horse-battery-staple",
    })
    .expect(201);
  return agent;
}

beforeEach(() => {
  vi.spyOn(geoapifyProvider, "autocomplete").mockResolvedValue([testLocation]);
  vi.spyOn(geoapifyProvider, "forwardGeocode").mockResolvedValue([testLocation]);
  vi.spyOn(geoapifyProvider, "reverseGeocode").mockResolvedValue(testLocation);
});

describe("place API integration", () => {
  it("requires authentication for all place endpoints", async () => {
    await request(app).get("/api/places/autocomplete?q=Avalon").expect(401);
    await request(app).get("/api/places/geocode?q=Avalon").expect(401);
    await request(app)
      .get("/api/places/reverse?latitude=47.56&longitude=-52.71")
      .expect(401);
    expect(geoapifyProvider.autocomplete).not.toHaveBeenCalled();
  });

  it("validates and returns normalized autocomplete and forward results", async () => {
    const agent = await authenticatedAgent();
    const autocomplete = await agent
      .get(
        "/api/places/autocomplete?q=Memorial&limit=4&latitude=47.56&longitude=-52.71",
      )
      .expect(200);
    const geocode = await agent
      .get("/api/places/geocode?q=Avalon%20Mall&limit=3")
      .expect(200);

    expect(autocomplete.body).toEqual({ locations: [testLocation] });
    expect(geoapifyProvider.autocomplete).toHaveBeenCalledWith("Memorial", {
      limit: 4,
      proximity: { latitude: 47.56, longitude: -52.71 },
    });
    expect(geocode.body).toEqual({ locations: [testLocation] });
    expect(geoapifyProvider.forwardGeocode).toHaveBeenCalledWith(
      "Avalon Mall",
      { limit: 3 },
    );
  });

  it("reverse geocodes valid coordinates", async () => {
    const agent = await authenticatedAgent();
    const response = await agent
      .get("/api/places/reverse?latitude=47.56&longitude=-52.71")
      .expect(200);

    expect(response.body).toEqual({ location: testLocation });
    expect(geoapifyProvider.reverseGeocode).toHaveBeenCalledWith(47.56, -52.71);
  });

  it("rejects malformed search and coordinate requests", async () => {
    const agent = await authenticatedAgent();
    await agent.get("/api/places/autocomplete?q=a").expect(400);
    await agent
      .get("/api/places/autocomplete?q=Avalon&latitude=47.56")
      .expect(400);
    await agent
      .get("/api/places/reverse?latitude=100&longitude=-52.71")
      .expect(400);
  });

  it("returns a safe timeout response without provider or credential details", async () => {
    vi.mocked(geoapifyProvider.autocomplete).mockRejectedValue(
      new PlaceProviderTimeoutError("secret-key provider detail"),
    );
    const agent = await authenticatedAgent();
    const response = await agent
      .get("/api/places/autocomplete?q=Avalon")
      .expect(504);

    expect(response.body).toEqual({ error: "Place search timed out" });
    expect(response.text).not.toContain("secret-key");
  });
});
