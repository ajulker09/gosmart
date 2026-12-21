import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

if (existsSync(".env")) {
  loadEnvFile(".env");
}

function parseDatabaseUrl(value, label) {
  if (!value) {
    throw new Error(`${label} is required`);
  }

  const url = new URL(value);
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error(`${label} must use PostgreSQL`);
  }

  return url;
}

const developmentUrl = parseDatabaseUrl(
  process.env.DATABASE_URL,
  "DATABASE_URL",
);
const explicitTestUrl = process.env.TEST_DATABASE_URL;
const testUrl = explicitTestUrl
  ? parseDatabaseUrl(explicitTestUrl, "TEST_DATABASE_URL")
  : new URL(developmentUrl);

if (!explicitTestUrl) {
  testUrl.hostname = "127.0.0.1";
  testUrl.port = "5433";
  testUrl.pathname = "/gosmart_test";
}

const testDatabaseName = decodeURIComponent(testUrl.pathname.slice(1));
if (!testDatabaseName.endsWith("_test")) {
  throw new Error("Refusing to test against a database not ending in _test");
}
if (testUrl.href === developmentUrl.href) {
  throw new Error("TEST_DATABASE_URL must not match DATABASE_URL");
}

function run(command, args, environment = process.env) {
  const result = spawnSync(command, args, {
    env: environment,
    stdio: "inherit",
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

const testEnvironment = {
  ...process.env,
  DATABASE_URL: testUrl.href,
  TEST_DATABASE_URL: testUrl.href,
  NODE_ENV: "test",
};

if (process.env.CI !== "true") {
  run("docker", ["compose", "up", "-d", "--wait", "postgres-test"]);
}

run(
  "npm",
  ["exec", "--workspace", "@gosmart/api", "--", "prisma", "migrate", "deploy"],
  testEnvironment,
);

const watch = process.argv.includes("--watch");
const child = spawn(
  "npm",
  ["run", watch ? "test:watch:run" : "test:run", "--workspace", "@gosmart/api"],
  { env: testEnvironment, stdio: "inherit" },
);

child.on("error", (error) => {
  throw error;
});
child.on("exit", (code, signal) => {
  if (process.env.CI !== "true") {
    run("docker", ["compose", "stop", "postgres-test"]);
  }

  process.exit(signal === "SIGINT" ? 130 : (code ?? 1));
});
