import { vi } from "vitest";

type MapEvent = "click" | "error" | "load";
type MapListener = (event?: unknown) => void;

export class GeoJSONSource {
  data: unknown;
  readonly setData = vi.fn((data: unknown) => {
    this.data = data;
    return Promise.resolve();
  });

  constructor(data: unknown) {
    this.data = data;
  }
}

export class Map {
  static instances: Map[] = [];
  static initializationError: Error | null = null;

  readonly addControl = vi.fn();
  readonly addLayer = vi.fn();
  readonly addSource = vi.fn((id: string, source: { data: unknown }) => {
    this.sources.set(id, new GeoJSONSource(source.data));
  });
  readonly canvas = document.createElement("canvas");
  readonly easeTo = vi.fn();
  readonly fitBounds = vi.fn();
  readonly getCanvas = vi.fn(() => this.canvas);
  readonly getSource = vi.fn((id: string) => this.sources.get(id));
  readonly getZoom = vi.fn(() => 12);
  readonly options: unknown;
  readonly remove = vi.fn();
  readonly resize = vi.fn();
  private readonly listeners = new globalThis.Map<MapEvent, MapListener[]>();
  private readonly sources = new globalThis.Map<string, GeoJSONSource>();

  constructor(options: unknown) {
    if (Map.initializationError) {
      throw Map.initializationError;
    }

    this.options = options;
    Map.instances.push(this);
  }

  on(event: MapEvent, listener: MapListener) {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  emit(event: MapEvent, payload?: unknown) {
    this.listeners.get(event)?.forEach((listener) => listener(payload));
  }

  static reset() {
    Map.instances = [];
    Map.initializationError = null;
  }
}

export class NavigationControl {
  constructor(readonly options?: unknown) {}
}

export class FullscreenControl {}

export class ScaleControl {
  constructor(readonly options?: unknown) {}
}

export const setWorkerUrl = vi.fn();
