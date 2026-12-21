import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv } from "vite";

const workspaceRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, workspaceRoot, "");

  return {
    envDir: workspaceRoot,
    optimizeDeps: {
      // MapLibre 6 resolves its ESM worker at runtime. Pre-bundling moves the
      // package into .vite/deps, where that relative worker path is invalid.
      exclude: ["maplibre-gl"],
    },
    plugins: [tailwindcss()],
    server: {
      proxy: {
        "/api": {
          target: env.API_PROXY_TARGET ?? "http://localhost:3001",
          changeOrigin: true,
        },
      },
    },
  };
});
