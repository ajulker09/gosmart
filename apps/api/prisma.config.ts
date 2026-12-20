import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { defineConfig } from "prisma/config";

config({
  path: fileURLToPath(new URL("../../.env", import.meta.url)),
  quiet: true,
});

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    // Generation does not require a live database or connection URL. Commands
    // that connect to PostgreSQL will report a configuration error when empty.
    url: process.env.DATABASE_URL ?? "",
  },
});
