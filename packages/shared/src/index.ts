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
  openingHours?: string;
  wheelchair?: string;
  timezone?: string;
}

export type ConstraintStrength = "hard" | "soft";
export type ConstraintStatus = "satisfied" | "violated" | "unknown" | "not_applicable";
export type ProposalFeasibility = "feasible" | "infeasible" | "unknown";

export interface ConstraintEvaluation {
  constraintId: string;
  constraintType: string;
  strength: ConstraintStrength;
  requiredValue: string;
  actualValue: string | null;
  status: ConstraintStatus;
  evidence: string[];
  explanation: string;
}

export interface ConstraintConflict {
  constraintId: string;
  constraintType: string;
  explanation: string;
  alternatives: string[];
}

export interface ProposalStopDuration {
  name: string;
  durationSeconds: number;
  isEstimate: boolean;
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
  /** A direction-preserving road point before the first user stop. */
  forwardVia?: RouteCoordinate | undefined;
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
  arrivalDeadline?: string | undefined;
  constraints?: unknown;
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
  arrivalDeadline?: string | null;
  constraints?: unknown;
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
  estimatedTripDurationSeconds?: number;
  estimatedArrivalAt?: string | null;
  departureAt?: string | null;
  timezone?: string | null;
  detourDistanceMeters?: number | null;
  detourDurationSeconds?: number | null;
  stopDurations?: ProposalStopDuration[];
  constraintEvaluations?: ConstraintEvaluation[];
  conflicts?: ConstraintConflict[];
  feasibility?: ProposalFeasibility;
  canConfirm?: boolean;
  requiresUnknownAcknowledgement?: boolean;
  rankingExplanation?: string | null;
  arrivalDeadlineAt?: string | null;
}

export interface AiLocationRequest {
  purpose: "origin";
}

export type PlanningPhase = "understanding" | "locations" | "routes" | "constraints" | "replanning";

export interface ClarificationOption {
  id: string;
  kind: "place" | "closest" | "delegate" | "route" | "conflict";
  label: string;
  description: string;
}

export interface AiChatResponse {
  options?: ClarificationOption[];
  destinationQuery?: string;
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

export const CONVERSATION_TITLE_MAX_LENGTH = 80;

export interface ConversationSummary {
  conversationId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationMessageRecord {
  messageId: string;
  position: number;
  role: "user" | "assistant";
  content: string;
  /** Selectable options. Only the latest assistant message carries actionable options. */
  options: ClarificationOption[];
  createdAt: string;
}

export type ConversationStatus = "idle" | "clarifying" | "proposed" | "confirmed";

export interface ConversationDetail {
  conversation: ConversationSummary;
  /** Revision of the persisted AI state. */
  revision: number;
  /** Messages in ascending position order. */
  messages: ConversationMessageRecord[];
  hasEarlierMessages: boolean;
  status: ConversationStatus;
  tripIntent: unknown;
  clarificationQuestion: string | null;
  /** Pending proposal that is still valid. */
  proposal: TripProposal | null;
  /** True when a stored proposal can no longer be shown and must be recalculated. */
  proposalExpired: boolean;
  /** The saved trip most recently confirmed in this conversation, while it is the current plan. */
  confirmedTrip: SavedTrip | null;
  destinationQuery?: string;
}

export interface ConversationListResponse {
  conversations: ConversationSummary[];
  nextCursor: string | null;
}

export interface ConversationResponse {
  conversation: ConversationSummary;
}

export interface ConversationMessagesResponse {
  messages: ConversationMessageRecord[];
  hasEarlierMessages: boolean;
}

export interface RenameConversationRequest {
  title: string;
}

export interface ConversationTurnResponse extends AiChatResponse {
  conversation: ConversationSummary;
  revision: number;
  /** Messages written by this turn. A GPS continuation replaces the previous assistant message. */
  messages: ConversationMessageRecord[];
}

export interface ConversationProposalResponse extends ProposalConfirmationResponse {
  conversationRevision: number;
}

export interface ConversationRevisionResponse {
  conversationRevision: number;
}
