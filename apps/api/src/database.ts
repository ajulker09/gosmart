import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

let prismaClient: PrismaClient | undefined;

function readDatabaseUrl(): string {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error("Database configuration is unavailable");
  }

  try {
    const protocol = new URL(databaseUrl).protocol;

    if (protocol !== "postgres:" && protocol !== "postgresql:") {
      throw new Error("Unsupported database protocol");
    }
  } catch {
    throw new Error("Database configuration is invalid");
  }

  return databaseUrl;
}

export function getPrismaClient(): PrismaClient {
  if (!prismaClient) {
    const adapter = new PrismaPg({ connectionString: readDatabaseUrl() });
    prismaClient = new PrismaClient({ adapter });
  }

  return prismaClient;
}

export async function disconnectPrismaClient(): Promise<void> {
  if (prismaClient) {
    await prismaClient.$disconnect();
    prismaClient = undefined;
  }
}
