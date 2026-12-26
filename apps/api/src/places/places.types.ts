import type { LocationResult } from "@gosmart/shared";

export interface SearchOptions {
  signal?: AbortSignal | undefined;
  limit: number;
  proximity?: {
    latitude: number;
    longitude: number;
  };
}

export interface PlaceProvider {
  autocomplete(query: string, options: SearchOptions): Promise<LocationResult[]>;
  forwardGeocode(query: string, options: SearchOptions): Promise<LocationResult[]>;
  reverseGeocode(latitude: number, longitude: number): Promise<LocationResult | null>;
}
