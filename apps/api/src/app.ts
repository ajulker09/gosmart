import express from "express";
import type { HealthResponse } from "@gosmart/shared";
import { authRouter } from "./auth/auth.routes.js";
import { getPrismaClient } from "./database.js";
import { placesRouter } from "./places/places.routes.js";
import { routesRouter } from "./routes/routes.routes.js";

export const app = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
app.use("/api/auth", authRouter);
app.use("/api/places", placesRouter);
app.use("/api/routes", routesRouter);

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
