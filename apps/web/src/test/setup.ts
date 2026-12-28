import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { Map } from "./maplibre.mock";

vi.mock("maplibre-gl", () => import("./maplibre.mock"));
vi.mock("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url", () => ({
  default: "/assets/maplibre-worker.test.js",
}));

const stored = new globalThis.Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: {
    get length() { return stored.size; },
    key: (index: number) => [...stored.keys()][index] ?? null,
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, String(value)),
    removeItem: (key: string) => void stored.delete(key),
    clear: () => stored.clear(),
  } satisfies Storage,
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  Map.reset();
  vi.unstubAllGlobals();
});
