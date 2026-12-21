import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { requireAuthentication } from "../auth/auth.middleware.js";
import {
  geoapifyProvider,
  PlaceProviderTimeoutError,
} from "./geoapify.provider.js";
import type { PlaceProvider, SearchOptions } from "./places.types.js";
import {
  reverseGeocodeSchema,
  searchPlacesSchema,
} from "./places.validation.js";

export const placesRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many place search requests" },
});

function searchOptions(value: {
  limit: number;
  latitude?: number | undefined;
  longitude?: number | undefined;
}): SearchOptions {
  const options: SearchOptions = { limit: value.limit };
  if (value.latitude !== undefined && value.longitude !== undefined) {
    options.proximity = {
      latitude: value.latitude,
      longitude: value.longitude,
    };
  }
  return options;
}

function sendProviderError(response: import("express").Response, error: unknown) {
  if (error instanceof PlaceProviderTimeoutError) {
    response.status(504).json({ error: "Place search timed out" });
    return;
  }
  console.error("Place provider request failed");
  response.status(503).json({ error: "Place search is temporarily unavailable" });
}

export function createPlacesRouter(provider: PlaceProvider = geoapifyProvider) {
  const router = Router();
  router.use(requireAuthentication, placesRateLimit);

  router.get("/autocomplete", async (request, response) => {
    const parsed = searchPlacesSchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: "Invalid place search request" });
      return;
    }
    try {
      const locations = await provider.autocomplete(
        parsed.data.q,
        searchOptions(parsed.data),
      );
      response.json({ locations });
    } catch (error) {
      sendProviderError(response, error);
    }
  });

  router.get("/geocode", async (request, response) => {
    const parsed = searchPlacesSchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: "Invalid geocoding request" });
      return;
    }
    try {
      const locations = await provider.forwardGeocode(
        parsed.data.q,
        searchOptions(parsed.data),
      );
      response.json({ locations });
    } catch (error) {
      sendProviderError(response, error);
    }
  });

  router.get("/reverse", async (request, response) => {
    const parsed = reverseGeocodeSchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: "Invalid reverse geocoding request" });
      return;
    }
    try {
      const location = await provider.reverseGeocode(
        parsed.data.latitude,
        parsed.data.longitude,
      );
      response.json({ location });
    } catch (error) {
      sendProviderError(response, error);
    }
  });

  return router;
}

export const placesRouter = createPlacesRouter();
