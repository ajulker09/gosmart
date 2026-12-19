import express from "express";
import type { HealthResponse } from "@gosmart/shared";

export const app = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));

app.get("/api/health", (_request, response) => {
  const health: HealthResponse = {
    status: "ok",
    service: "gosmart-api",
  };

  response.json(health);
});
