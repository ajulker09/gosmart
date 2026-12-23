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

export type TripStatus = "PLANNED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
export type TripStopType = "ORIGIN" | "WAYPOINT" | "DESTINATION";
export type TripStopStatus = "PENDING" | "VISITED" | "SKIPPED";

export interface TripStopInput extends RouteCoordinate {
  address?: string | undefined;
  estimatedDurationSeconds: number;
  name: string;
  providerPlaceId?: string | undefined;
  type: TripStopType;
}

export interface CreateTripRequest {
  confirmationKey: string;
  estimatedDurationSeconds: number;
  stops: TripStopInput[];
  totalDistanceMeters: number;
}

export interface SavedTripStop extends TripStopInput {
  position: number;
  status: TripStopStatus;
  stopId: string;
}

export interface SavedTrip {
  completedAt: string | null;
  createdAt: string;
  estimatedDurationSeconds: number;
  status: TripStatus;
  stops: SavedTripStop[];
  totalDistanceMeters: number;
  tripId: string;
  updatedAt: string;
}

export interface TripResponse {
  trip: SavedTrip;
}

export interface TripsResponse {
  trips: SavedTrip[];
}

export interface TripProposalStop extends LocationResult {
  estimatedStopDurationSeconds: number;
}

export interface TripProposal {
  proposalId: string;
  revision: number;
  expiresAt: string;
  origin: TripProposalStop;
  destination: TripProposalStop;
  waypoints: TripProposalStop[];
  route: ComputedRoute;
  totalDistanceMeters: number;
  estimatedDrivingDurationSeconds: number;
  estimatedStopDurationSeconds: number;
  assumptions: string[];
  unresolvedConstraints: string[];
  explanation: string;
}

export interface AiLocationRequest {
  purpose: "origin";
}

export interface AiChatResponse {
  message: string;
  intent: string;
  tripIntent: unknown;
  clarificationQuestion: string | null;
  proposal: TripProposal | null;
  locationRequest: AiLocationRequest | null;
}

export interface ProposalConfirmationResponse {
  trip: SavedTrip;
  proposalId: string;
  revision: number;
}
