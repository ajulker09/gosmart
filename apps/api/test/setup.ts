import { afterAll, afterEach, beforeEach, vi } from "vitest";
import {
  disconnectPrismaClient,
  getPrismaClient,
} from "../src/database.js";
import {
  loginRateLimit,
  registerRateLimit,
} from "../src/auth/auth.routes.js";
import { placesRateLimit } from "../src/places/places.routes.js";
import { routesRateLimit } from "../src/routes/routes.routes.js";
import { chatIpLimit, conversationsRateLimit } from "../src/conversations/conversations.routes.js";

function assertIsolatedTestDatabase(): void {
  const databaseUrl = process.env.DATABASE_URL;
  const testDatabaseUrl = process.env.TEST_DATABASE_URL;

  if (!databaseUrl || !testDatabaseUrl || databaseUrl !== testDatabaseUrl) {
    throw new Error(
      "Tests require matching DATABASE_URL and TEST_DATABASE_URL values",
    );
  }

  const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
  if (!databaseName.endsWith("_test")) {
    throw new Error("Refusing to clean a database not ending in _test");
  }
}

async function cleanTestDatabase(): Promise<void> {
  assertIsolatedTestDatabase();
  const prisma = getPrismaClient();
  await prisma.evaluationEvent.deleteMany();
  await prisma.user.deleteMany();
}

beforeEach(async () => {
  for (const key of ["127.0.0.1", "::/56"]) {
    await conversationsRateLimit.resetKey(key);
    await chatIpLimit.resetKey(key);
    await registerRateLimit.resetKey(key);
    await loginRateLimit.resetKey(key);
    await placesRateLimit.resetKey(key);
    await routesRateLimit.resetKey(key);
  }
  await cleanTestDatabase();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await cleanTestDatabase();
  await disconnectPrismaClient();
});
