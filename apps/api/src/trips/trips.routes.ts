import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { requireAuthentication, requireTrustedOrigin } from "../auth/auth.middleware.js";
import { InvalidTripTransitionError, TripNotFoundError, tripsService } from "./trips.service.js";
import { createTripSchema, tripIdSchema, updateTripSchema } from "./trips.validation.js";

const tripsRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many trip requests" },
});

export const tripsRouter = Router();
tripsRouter.use(requireAuthentication, tripsRateLimit);

tripsRouter.get("/", async (request, response) => {
  try {
    const trips = await tripsService.list(request.authenticatedUser!.userId);
    response.json({ trips });
  } catch {
    console.error("Trip list failed");
    response.status(503).json({ error: "Trip history is temporarily unavailable" });
  }
});

tripsRouter.get("/:tripId", async (request, response) => {
  const parsedId = tripIdSchema.safeParse(request.params.tripId);
  if (!parsedId.success) return void response.status(400).json({ error: "Invalid trip identifier" });
  try {
    response.json({ trip: await tripsService.get(request.authenticatedUser!.userId, parsedId.data) });
  } catch (error) {
    if (error instanceof TripNotFoundError) return void response.status(404).json({ error: "Trip not found" });
    console.error("Trip lookup failed");
    response.status(503).json({ error: "Trip service unavailable" });
  }
});

tripsRouter.post("/", requireTrustedOrigin, async (request, response) => {
  const parsed = createTripSchema.safeParse(request.body);
  if (!parsed.success) return void response.status(400).json({ error: "Invalid trip" });
  try {
    const result = await tripsService.create(request.authenticatedUser!.userId, parsed.data);
    response.status(result.created ? 201 : 200).json({ trip: result.trip });
  } catch {
    console.error("Trip creation failed");
    response.status(503).json({ error: "Trip could not be saved" });
  }
});

tripsRouter.patch("/:tripId", requireTrustedOrigin, async (request, response) => {
  const parsedId = tripIdSchema.safeParse(request.params.tripId);
  const parsedBody = updateTripSchema.safeParse(request.body);
  if (!parsedId.success || !parsedBody.success) return void response.status(400).json({ error: "Invalid trip update" });
  try {
    const trip =
      parsedBody.data.visitedStopPosition !== undefined
        ? await tripsService.markStopVisited(
            request.authenticatedUser!.userId,
            parsedId.data,
            parsedBody.data.visitedStopPosition,
          )
        : await tripsService.updateStatus(
            request.authenticatedUser!.userId,
            parsedId.data,
            parsedBody.data.status!,
          );
    response.json({ trip });
  } catch (error) {
    if (error instanceof TripNotFoundError) return void response.status(404).json({ error: "Trip not found" });
    if (error instanceof InvalidTripTransitionError) return void response.status(409).json({ error: "Invalid trip status transition" });
    console.error("Trip update failed");
    response.status(503).json({ error: "Trip could not be updated" });
  }
});

tripsRouter.delete("/:tripId", requireTrustedOrigin, async (request, response) => {
  const parsedId = tripIdSchema.safeParse(request.params.tripId);
  if (!parsedId.success) return void response.status(400).json({ error: "Invalid trip identifier" });
  try {
    await tripsService.delete(request.authenticatedUser!.userId, parsedId.data);
    response.status(204).end();
  } catch (error) {
    if (error instanceof TripNotFoundError) return void response.status(404).json({ error: "Trip not found" });
    console.error("Trip deletion failed");
    response.status(503).json({ error: "Trip could not be deleted" });
  }
});
