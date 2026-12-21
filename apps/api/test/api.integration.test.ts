import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import { disconnectPrismaClient } from "../src/database.js";

afterEach(async () => {
  await disconnectPrismaClient();
});

describe("health API integration", () => {
  it("GET /api/health returns HTTP 200", async () => {
    const response = await request(app).get("/api/health").expect(200);

    expect(response.body).toEqual({
      status: "ok",
      service: "gosmart-api",
    });
  });

  it("GET /api/health/db returns HTTP 200 when PostgreSQL is connected", async () => {
    const response = await request(app).get("/api/health/db").expect(200);

    expect(response.body).toEqual({ status: "ok", database: "connected" });
  });

  it("GET /api/health/db returns a safe HTTP 503 when PostgreSQL is unavailable", async () => {
    const testDatabaseUrl = process.env.DATABASE_URL;
    if (!testDatabaseUrl) {
      throw new Error("DATABASE_URL is required for API integration tests");
    }

    await disconnectPrismaClient();
    process.env.DATABASE_URL =
      "postgresql://test_user:sensitive-test-password@127.0.0.1:1/gosmart_test";
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const response = await request(app).get("/api/health/db").expect(503);

      expect(response.body).toEqual({
        status: "error",
        database: "unavailable",
      });
      expect(response.text).not.toContain("sensitive-test-password");
      expect(response.text).not.toContain("postgresql://");
      expect(errorLog).toHaveBeenCalledWith("Database health check failed");
    } finally {
      process.env.DATABASE_URL = testDatabaseUrl;
      await disconnectPrismaClient();
    }
  });
});
