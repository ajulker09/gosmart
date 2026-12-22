import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { Map } from "./maplibre.mock";

vi.mock("maplibre-gl", () => import("./maplibre.mock"));
vi.mock("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url", () => ({
  default: "/assets/maplibre-worker.test.js",
}));

afterEach(() => {
  cleanup();
  Map.reset();
  vi.unstubAllGlobals();
});
