import { afterAll, beforeEach } from "vitest";
import {
  disconnectPrismaClient,
  getPrismaClient,
} from "../src/database.js";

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
  await cleanTestDatabase();
});

afterAll(async () => {
  await cleanTestDatabase();
  await disconnectPrismaClient();
});
