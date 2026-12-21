/** Contract returned by the API health endpoint. */
export interface HealthResponse {
  status: "ok";
  service: "gosmart-api";
}

/** Provider-independent place returned by GoSmart's location services. */
export interface LocationResult {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  resultType: string;
  name?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  country?: string;
  postcode?: string;
}

export interface LocationResultsResponse {
  locations: LocationResult[];
}

export interface LocationResponse {
  location: LocationResult | null;
}

export interface RouteCoordinate {
  latitude: number;
  longitude: number;
}

export interface ComputeRouteRequest {
  origin: RouteCoordinate;
  destination: RouteCoordinate;
  waypoints: RouteCoordinate[];
}

export interface RouteInstruction {
  text: string;
  distanceMeters: number;
  durationSeconds: number;
}

export interface RouteLeg {
  distanceMeters: number;
  durationSeconds: number;
  instructions: RouteInstruction[];
}

export interface ComputedRoute {
  geometry: {
    type: "MultiLineString";
    coordinates: number[][][];
  };
  distanceMeters: number;
  durationSeconds: number;
  legs: RouteLeg[];
}

export interface ComputeRouteResponse {
  route: ComputedRoute;
}
