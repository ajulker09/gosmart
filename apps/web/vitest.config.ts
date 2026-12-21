import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.tsx"],
    reporters: ["verbose"],
    restoreMocks: true,
    setupFiles: ["./src/test/setup.ts"],
  },
});
