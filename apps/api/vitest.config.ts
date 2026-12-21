import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    fileParallelism: false,
    include: ["test/**/*.test.ts"],
    reporters: ["verbose"],
    restoreMocks: true,
    setupFiles: ["./test/setup.ts"],
    hookTimeout: 15_000,
    testTimeout: 15_000,
  },
});
