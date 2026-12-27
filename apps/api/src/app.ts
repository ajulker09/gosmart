import express, { type NextFunction, type Request, type Response } from "express";
import type { HealthResponse } from "@gosmart/shared";
import { authRouter } from "./auth/auth.routes.js";
import { conversationsRouter } from "./conversations/conversations.routes.js";
import { getPrismaClient } from "./database.js";
import { placesRouter } from "./places/places.routes.js";
import { routesRouter } from "./routes/routes.routes.js";
import { tripsRouter } from "./trips/trips.routes.js";

export const app = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
app.use("/api/auth", authRouter);
app.use("/api/conversations", conversationsRouter);
app.use("/api/places", placesRouter);
app.use("/api/routes", routesRouter);
app.use("/api/trips", tripsRouter);

app.get("/api/health", (_request, response) => {
  const health: HealthResponse = {
    status: "ok",
    service: "gosmart-api",
  };

  response.json(health);
});

app.get("/api/health/db", async (_request, response) => {
  try {
    await getPrismaClient().$queryRaw`SELECT 1`;
    response.json({ status: "ok", database: "connected" });
  } catch {
    console.error("Database health check failed");
    response.status(503).json({ status: "error", database: "unavailable" });
  }
});

app.use("/api", (_request, response) => {
  response.status(404).json({ error: "Not found" });
});

app.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  const details = typeof error === "object" && error !== null ? error : {};
  const type = "type" in details ? details.type : undefined;
  const status = "status" in details && typeof details.status === "number" ? details.status : undefined;

  if (type === "entity.parse.failed") {
    response.status(400).json({ error: "Invalid JSON request" });
    return;
  }
  if (type === "entity.too.large" || status === 413) {
    response.status(413).json({ error: "Request body is too large" });
    return;
  }
  if (status !== undefined && status >= 400 && status < 500) {
    response.status(status).json({ error: "Invalid request" });
    return;
  }

  console.error("Unhandled API error");
  response.status(500).json({ error: "Internal server error" });
});
