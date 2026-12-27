import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComputedRoute, SavedTrip, TripProposal, TripProposalStop } from "@gosmart/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthContext } from "../features/auth/AuthContext";
import { DashboardPage } from "../pages/DashboardPage";
import { CHAT_URL, CONVERSATION_ID, conversationDetail, conversationSummary, messageRecord, withConversations } from "./conversation.mock";
import { Map } from "./maplibre.mock";

function place(id: string, name: string, latitude: number): TripProposalStop {
  return { id, name, label: name, latitude, longitude: -52.7, resultType: "amenity", estimatedStopDurationSeconds: 0 };
}

const home = place("home", "Home", 47.5);
const market = place("market", "Market", 47.52);
const airport = place("airport", "Airport", 47.6);
const harbour = place("harbour", "Harbour", 47.55);
const library = place("library", "Library", 47.58);

function routeTo(destination: TripProposalStop, distanceMeters: number, instruction: string): ComputedRoute {
  return {
    geometry: { type: "MultiLineString", coordinates: [[[-52.7, 47.5], [-52.7, destination.latitude]]] },
    distanceMeters,
    durationSeconds: 600,
    legs: [{ distanceMeters, durationSeconds: 600, instructions: [{ text: instruction, distanceMeters: 500, durationSeconds: 60 }] }],
  };
}

function proposal(overrides: Partial<TripProposal> = {}): TripProposal {
  const destination = overrides.destination ?? airport;
  const route = routeTo(destination, 8_000, `Drive to ${destination.name}`);
  return {
    proposalId: "10000000-0000-4000-8000-000000000001",
    revision: 1,
    expiresAt: "2099-01-01T00:00:00.000Z",
    origin: home,
    destination,
    waypoints: [market],
    route,
    totalDistanceMeters: route.distanceMeters,
    estimatedDrivingDurationSeconds: route.durationSeconds,
    estimatedStopDurationSeconds: 0,
    assumptions: [],
    unresolvedConstraints: [],
    explanation: "Verified proposal",
    feasibility: "feasible",
    canConfirm: true,
    constraintEvaluations: [{
      constraintId: "duration", constraintType: "maximum_duration", strength: "hard",
      requiredValue: "30 min", actualValue: "10 min", status: "satisfied", evidence: [],
      explanation: "The trip fits the time limit.",
    }],
    ...overrides,
  };
}

const confirmedTrip: SavedTrip = {
  tripId: "11111111-1111-4111-8111-111111111111",
  status: "PLANNED",
  totalDistanceMeters: 3_000,
  estimatedDurationSeconds: 600,
  createdAt: "2026-12-21T12:00:00.000Z",
  updatedAt: "2026-12-21T12:00:00.000Z",
  completedAt: null,
  stops: [home, harbour].map((location, index) => ({
    stopId: `s${index}`, position: index, type: index === 0 ? "ORIGIN" : "DESTINATION",
    name: location.label, address: location.label, latitude: location.latitude, longitude: location.longitude,
    providerPlaceId: location.id, estimatedDurationSeconds: 0, status: "PENDING",
  })),
};
const confirmedRoute = routeTo(harbour, 3_000, "Drive to Harbour");

function chatReply(next: TripProposal | null, intent = "plan_trip") {
  return Response.json({
    message: next ? `Review revision ${next.revision} to ${next.destination.name}.` : "The plan was dropped.",
    intent, tripIntent: {}, clarificationQuestion: null, proposal: next, locationRequest: null,
  });
}

type Handler = () => Response | Promise<Response>;

function installApi(chat: Handler[], overrides: { reject?: Handler; route?: Handler } = {}) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", withConversations(vi.fn<typeof fetch>((input) => {
    const url = String(input);
    calls.push(url);
    if (url === CHAT_URL) return Promise.resolve(chat.shift()!());
    if (url.endsWith("/reject")) return Promise.resolve(overrides.reject?.() ?? Response.json({ conversationRevision: 2 }));
    if (url.endsWith("/confirm")) return Promise.resolve(Response.json({ trip: confirmedTrip, proposalId: "p", revision: 1 }, { status: 201 }));
    if (url === "/api/trips") return Promise.resolve(Response.json({ trips: [confirmedTrip] }));
    if (url === "/api/routes/compute") return Promise.resolve(overrides.route?.() ?? Response.json({ route: confirmedRoute }));
    return Promise.reject(new Error(`Unexpected request: ${url}`));
  })));
  return calls;
}

function renderDashboard() {
  vi.stubEnv("VITE_GEOAPIFY_MAP_API_KEY", "test-key");
  render(
    <AuthContext.Provider
      value={{
        user: { userId: "user", name: "Trip User", email: "trip@example.com" },
        status: "authenticated", isLoading: false, login: vi.fn(), register: vi.fn(), logout: vi.fn(),
      }}
    >
      <DashboardPage />
    </AuthContext.Provider>,
  );
  act(() => Map.instances[0]?.emit("load"));
}

function source(id: string) {
  return Map.instances[0]?.getSource(id)?.data as { type: string; features?: Array<{ geometry: { coordinates: number[] } }>; geometry?: unknown } | undefined;
}

function featureCount(id: string) {
  return source(id)?.features?.length ?? 0;
}

function hasRoute() {
  return source("gosmart-route")?.type === "Feature";
}

async function send(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.click(screen.getByRole("tab", { name: "AI Chat" }));
  await user.type(await screen.findByRole("textbox", { name: "Message GoSmart" }), text);
  await user.click(screen.getByRole("button", { name: "Send message" }));
}

function directions() {
  return within(document.getElementById("directions-panel")!);
}

function expectCleared() {
  expect(screen.queryByRole("region", { name: "AI trip proposal" })).not.toBeInTheDocument();
  expect(screen.queryByText(/The trip fits the time limit/)).not.toBeInTheDocument();
  expect(hasRoute()).toBe(false);
  expect(featureCount("gosmart-destination")).toBe(0);
  expect(featureCount("gosmart-waypoints")).toBe(0);
  expect(directions().queryByRole("region", { name: "Route directions", hidden: true })).not.toBeInTheDocument();
}

async function reopenConfirmedTrip(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "History" }));
  await user.click(await screen.findByRole("button", { name: "Reopen" }));
}

afterEach(() => vi.unstubAllEnvs());

describe("trip proposal cleanup", () => {
  it("clears the route, markers, summary and constraints when a proposal is rejected", async () => {
    const calls = installApi([() => chatReply(proposal())]);
    const user = userEvent.setup();
    renderDashboard();
    await send(user, "Plan to the airport");
    expect(await screen.findByRole("region", { name: "AI trip proposal" })).toBeVisible();
    expect(hasRoute()).toBe(true);
    expect(featureCount("gosmart-waypoints")).toBe(1);
    expect(directions().getByText("Drive to Airport")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reject" }));
    expectCleared();
    expect(featureCount("gosmart-origin")).toBe(0);
    await waitFor(() => expect(calls).toContain(`/api/conversations/${CONVERSATION_ID}/proposals/${proposal().proposalId}/reject`));
  });

  it("still clears a proposal the server has already dropped and ignores a repeated copy", async () => {
    installApi(
      [() => chatReply(proposal()), () => chatReply(proposal(), "general_conversation")],
      { reject: () => Response.json({ error: "Pending proposal not found" }, { status: 404 }) },
    );
    const user = userEvent.setup();
    renderDashboard();
    await send(user, "Plan to the airport");
    await user.click(await screen.findByRole("button", { name: "Reject" }));
    expectCleared();

    await send(user, "Hello");
    await waitFor(() => expect(screen.getAllByText("Review revision 1 to Airport.")).toHaveLength(2));
    expectCleared();
  });

  it("restores the previously confirmed trip after rejecting a replacement proposal", async () => {
    installApi([
      () => chatReply(proposal()),
      () => chatReply(proposal({ revision: 2, destination: library, waypoints: [] }), "modify_trip"),
    ]);
    const user = userEvent.setup();
    renderDashboard();
    await reopenConfirmedTrip(user);
    expect(await screen.findByText("Drive to Harbour")).toBeVisible();

    await send(user, "Plan to the airport");
    await screen.findByRole("region", { name: "AI trip proposal" });
    await send(user, "Go to the library instead");
    await screen.findByText("Review revision 2 to Library.");
    expect(directions().getByText("Drive to Library")).toBeInTheDocument();
    expect(directions().queryByText("Drive to Airport")).not.toBeInTheDocument();
    expect(featureCount("gosmart-waypoints")).toBe(0);

    await user.click(screen.getByRole("button", { name: "Reject" }));
    expect(screen.queryByRole("region", { name: "AI trip proposal" })).not.toBeInTheDocument();
    expect(source("gosmart-route")?.geometry).toEqual(confirmedRoute.geometry);
    expect(source("gosmart-destination")?.features?.[0]?.geometry.coordinates).toEqual([harbour.longitude, harbour.latitude]);
    await user.click(screen.getByRole("tab", { name: "Directions" }));
    expect(screen.getByText("Trip saved")).toBeVisible();
    expect(screen.getByText("Drive to Harbour")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Destination" })).toHaveValue("Harbour");
  });

  it("keeps the pending proposal when planning is cancelled and ignores the late response", async () => {
    let finish: ((response: Response) => void) | undefined;
    const late = proposal({ revision: 2, destination: library });
    const calls = installApi([
      () => chatReply(proposal()),
      () => new Promise<Response>((resolve) => { finish = resolve; }),
      () => chatReply(proposal(), "general_conversation"),
    ]);
    const user = userEvent.setup();
    renderDashboard();
    await send(user, "Plan to the airport");
    await screen.findByRole("region", { name: "AI trip proposal" });
    await send(user, "Change destination");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Planning cancelled");
    expect(screen.getByRole("region", { name: "AI trip proposal" })).toBeVisible();
    expect(directions().getByText("Drive to Airport")).toBeInTheDocument();

    await act(async () => { finish?.(chatReply(late, "modify_trip")); });
    expect(screen.queryByText("Review revision 2 to Library.")).not.toBeInTheDocument();
    expect(directions().getByText("Drive to Airport")).toBeInTheDocument();
    expect(calls.filter((url) => url.endsWith("/reject"))).toHaveLength(0);

    await user.clear(screen.getByRole("textbox", { name: "Message GoSmart" }));
    await send(user, "Thanks");
    await waitFor(() => expect(screen.getAllByText("Review revision 1 to Airport.")).toHaveLength(2));
    expect(screen.getByRole("region", { name: "AI trip proposal" })).toBeVisible();
    expect(calls.filter((url) => url.endsWith("/reject"))).toHaveLength(0);
  });

  it("clears the preview when a later response no longer includes a proposal", async () => {
    installApi([() => chatReply(proposal()), () => chatReply(null, "modify_trip")]);
    const user = userEvent.setup();
    renderDashboard();
    await send(user, "Plan to the airport");
    await screen.findByRole("region", { name: "AI trip proposal" });
    await send(user, "Never mind");
    await screen.findByText("The plan was dropped.");
    expectCleared();
  });

  it("keeps a confirmed proposal's route and does not reopen it on later messages", async () => {
    installApi([
      () => chatReply(proposal()),
      () => chatReply(proposal(), "general_conversation"),
      () => chatReply(null),
    ]);
    const user = userEvent.setup();
    renderDashboard();
    await send(user, "Plan to the airport");
    await user.click(await screen.findByRole("button", { name: "Confirm trip" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "AI trip proposal" })).not.toBeInTheDocument());
    await send(user, "Thanks");
    await waitFor(() => expect(screen.getAllByText("Review revision 1 to Airport.")).toHaveLength(2));
    expect(screen.queryByRole("region", { name: "AI trip proposal" })).not.toBeInTheDocument();
    await send(user, "Something else");
    await screen.findByText("The plan was dropped.");
    expect(hasRoute()).toBe(true);
    expect(directions().getByText("Trip saved")).toBeInTheDocument();
  });

  it("does not let a stale route calculation replace or restore a proposal route", async () => {
    let finishRoute: ((response: Response) => void) | undefined;
    let routeCalls = 0;
    installApi([() => chatReply(proposal())], {
      route: () => {
        routeCalls += 1;
        return routeCalls === 1
          ? new Promise<Response>((resolve) => { finishRoute = resolve; })
          : Response.json({ route: confirmedRoute });
      },
    });
    const user = userEvent.setup();
    renderDashboard();
    await reopenConfirmedTrip(user);
    await send(user, "Plan to the airport");
    await screen.findByRole("region", { name: "AI trip proposal" });
    await act(async () => { finishRoute?.(Response.json({ route: confirmedRoute })); });
    expect(directions().getByText("Drive to Airport")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(directions().getByText("Drive to Harbour")).toBeInTheDocument());
    expect(routeCalls).toBe(2);
  });

  it("keeps the pending proposal across history and dismisses it when another trip is reopened", async () => {
    installApi([() => chatReply(proposal())]);
    const user = userEvent.setup();
    renderDashboard();
    await send(user, "Plan to the airport");
    await screen.findByRole("region", { name: "AI trip proposal" });
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(screen.getByRole("button", { name: "Close history" }));
    expect(screen.getByRole("region", { name: "AI trip proposal" })).toBeVisible();

    await reopenConfirmedTrip(user);
    expect(await screen.findByText("Drive to Harbour")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "AI Chat" }));
    expect(screen.queryByRole("region", { name: "AI trip proposal" })).not.toBeInTheDocument();
  });

  it("defers a proposal that arrives during navigation until navigation ends", async () => {
    installApi([() => chatReply(proposal())]);
    const user = userEvent.setup();
    renderDashboard();
    await reopenConfirmedTrip(user);
    expect(await screen.findByText("Drive to Harbour")).toBeVisible();
    await user.click(screen.getByLabelText("Development driving simulator"));
    await user.click(screen.getByRole("button", { name: "Start navigation" }));
    await screen.findByRole("button", { name: "End navigation" });

    await send(user, "Plan to the airport");
    expect(await screen.findByText("The map will update after navigation ends.")).toBeVisible();
    expect(directions().queryByText("Drive to Airport")).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Directions" }));
    await user.click(screen.getByRole("button", { name: "End navigation" }));
    expect(await screen.findByText("Drive to Airport")).toBeVisible();
  });

  it("keeps a background-restored proposal until AI Chat is opened", async () => {
    const calls = installApi([]);
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input, init) => {
      const url = String(input);
      if (url === "/api/conversations") return Promise.resolve(Response.json({ conversations: [conversationSummary()], nextCursor: null }));
      if (url === `/api/conversations/${CONVERSATION_ID}`) {
        return Promise.resolve(Response.json(conversationDetail({
          revision: 1, status: "proposed", proposal: proposal(),
          messages: [messageRecord(1, "user", "Plan"), messageRecord(2, "assistant", "Review")],
        })));
      }
      return base(input, init);
    }));
    const user = userEvent.setup();
    renderDashboard();
    await screen.findByText("Review");
    expect(hasRoute()).toBe(false);

    await reopenConfirmedTrip(user);
    expect(await screen.findByText("Drive to Harbour")).toBeVisible();
    expect(calls.some(url => url.endsWith("/reject"))).toBe(false);

    await user.click(screen.getByRole("tab", { name: "AI Chat" }));
    expect(await screen.findByRole("region", { name: "AI trip proposal" })).toBeVisible();
    await waitFor(() => expect(directions().getByText("Drive to Airport")).toBeInTheDocument());
  });

  it("dismisses the proposal when the user edits the route manually", async () => {
    installApi([() => chatReply(proposal())]);
    const user = userEvent.setup();
    renderDashboard();
    await send(user, "Plan to the airport");
    await screen.findByRole("region", { name: "AI trip proposal" });
    await user.click(screen.getByRole("tab", { name: "Directions" }));
    await user.click(screen.getByRole("button", { name: "Remove stop 1" }));
    expect(screen.getByRole("combobox", { name: "Destination" })).toHaveValue("Airport");
    await user.click(screen.getByRole("tab", { name: "AI Chat" }));
    expect(screen.queryByRole("region", { name: "AI trip proposal" })).not.toBeInTheDocument();
  });
});
