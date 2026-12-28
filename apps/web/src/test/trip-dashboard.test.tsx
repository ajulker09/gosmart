import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SavedTrip, TripStatus } from "@gosmart/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthContext } from "../features/auth/AuthContext";
import { DashboardPage } from "../pages/DashboardPage";
import { Map } from "./maplibre.mock";

const origin = {
  id: "origin",
  label: "Memorial University",
  name: "Memorial University",
  latitude: 47.5724,
  longitude: -52.7322,
  resultType: "amenity",
};
const stop = {
  id: "stop",
  label: "Farmers' Market",
  name: "Farmers' Market",
  latitude: 47.555,
  longitude: -52.75,
  resultType: "amenity",
};
const destination = {
  id: "destination",
  label: "Avalon Mall",
  name: "Avalon Mall",
  latitude: 47.5618,
  longitude: -52.7544,
  resultType: "amenity",
};
const route = {
  geometry: {
    type: "MultiLineString" as const,
    coordinates: [[[-52.7322, 47.5724], [-52.75, 47.555], [-52.7544, 47.5618]]],
  },
  distanceMeters: 4250,
  durationSeconds: 690,
  legs: [
    {
      distanceMeters: 2000,
      durationSeconds: 300,
      instructions: [{ text: "Drive to the market", distanceMeters: 2000, durationSeconds: 300 }],
    },
    {
      distanceMeters: 2250,
      durationSeconds: 390,
      instructions: [{ text: "Continue to Avalon Mall", distanceMeters: 2250, durationSeconds: 390 }],
    },
  ],
};

function savedTrip(status: TripStatus = "PLANNED"): SavedTrip {
  return {
    tripId: "11111111-1111-4111-8111-111111111111",
    status,
    totalDistanceMeters: 4250,
    estimatedDurationSeconds: 690,
    createdAt: "2026-12-21T12:00:00.000Z",
    updatedAt: "2026-12-21T12:00:00.000Z",
    completedAt: status === "COMPLETED" ? "2026-12-21T12:12:00.000Z" : null,
    stops: [
      { stopId: "s0", position: 0, type: "ORIGIN", name: origin.name, address: origin.label, latitude: origin.latitude, longitude: origin.longitude, providerPlaceId: origin.id, estimatedDurationSeconds: 0, status: status === "PLANNED" ? "PENDING" : "VISITED" },
      { stopId: "s1", position: 1, type: "WAYPOINT", name: stop.name, address: stop.label, latitude: stop.latitude, longitude: stop.longitude, providerPlaceId: stop.id, estimatedDurationSeconds: 0, status: status === "COMPLETED" ? "VISITED" : "PENDING" },
      { stopId: "s2", position: 2, type: "DESTINATION", name: destination.name, address: destination.label, latitude: destination.latitude, longitude: destination.longitude, providerPlaceId: destination.id, estimatedDurationSeconds: 0, status: status === "COMPLETED" ? "VISITED" : "PENDING" },
    ],
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installApi(initialTrips: SavedTrip[] = []) {
  const trips = [...initialTrips];
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fetchMock = vi.fn<typeof fetch>((input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });

    if (url.includes("/api/places/autocomplete")) {
      const query = decodeURIComponent(url);
      const locations = query.includes("Memorial")
        ? [origin]
        : query.includes("Avalon")
          ? [destination]
          : query.includes("Farmers")
            ? [stop]
            : [];
      return Promise.resolve(json({ locations }));
    }
    if (url === "/api/conversations" && method === "GET") return Promise.resolve(json({ conversations: [], nextCursor: null }));
    if (url === "/api/routes/compute") return Promise.resolve(json({ route }));
    if (url === "/api/trips" && method === "POST") {
      const request = body as { confirmationKey: string };
      const existing = trips.find((trip) => trip.tripId === request.confirmationKey);
      if (existing) return Promise.resolve(json({ trip: existing }));
      const created = { ...savedTrip(), tripId: request.confirmationKey };
      trips.push(created);
      return Promise.resolve(json({ trip: created }, 201));
    }
    if (url === "/api/trips" && method === "GET") return Promise.resolve(json({ trips }));
    if (url.startsWith("/api/trips/") && method === "PATCH") {
      const tripId = url.slice("/api/trips/".length);
      const index = trips.findIndex((trip) => trip.tripId === tripId);
      const current = trips[index] ?? savedTrip();
      const update = body as { status?: TripStatus; visitedStopPosition?: number };
      const next: SavedTrip = {
        ...current,
        status: update.status ?? current.status,
        stops: current.stops.map((item) =>
          update.visitedStopPosition !== undefined && item.position <= update.visitedStopPosition && item.type !== "DESTINATION"
            ? { ...item, status: "VISITED" }
            : item,
        ),
      };
      if (index >= 0) trips[index] = next;
      return Promise.resolve(json({ trip: next }));
    }
    if (url.startsWith("/api/trips/") && method === "DELETE") {
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    return Promise.reject(new Error(`Unexpected request: ${method} ${url}`));
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, trips };
}

function renderDashboard() {
  render(
    <AuthContext.Provider
      value={{
        user: { userId: "user", name: "Trip User", email: "trip@example.com" },
        status: "authenticated",
        isLoading: false,
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn(),
      }}
    >
      <DashboardPage />
    </AuthContext.Provider>,
  );
  act(() => Map.instances[0]?.emit("load"));
}

async function choose(user: ReturnType<typeof userEvent.setup>, label: string, query: string, option: RegExp) {
  await user.type(screen.getByRole("combobox", { name: label }), query);
  await user.click(await screen.findByRole("option", { name: option }));
}

async function planTrip(user: ReturnType<typeof userEvent.setup>) {
  await choose(user, "Origin", "Memorial", /Memorial University/);
  await user.click(screen.getByRole("button", { name: /Add stop/ }));
  await choose(user, "Stop 1", "Farmers", /Farmers' Market/);
  await choose(user, "Destination", "Avalon", /Avalon Mall/);
  await user.click(screen.getByRole("button", { name: "Get directions" }));
  expect(await screen.findByRole("button", { name: "Save this trip" })).toBeVisible();
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Map.reset();
});

describe("dashboard trip persistence", () => {
  it("saves a calculated trip explicitly and does not offer another save", async () => {
    const api = installApi();
    const user = userEvent.setup();
    renderDashboard();
    await planTrip(user);

    expect(api.calls.filter((call) => call.url === "/api/trips" && call.method === "POST")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Save this trip" }));

    expect(await screen.findByText("Trip saved")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save this trip" })).not.toBeInTheDocument();
    const saves = api.calls.filter((call) => call.url === "/api/trips" && call.method === "POST");
    expect(saves).toHaveLength(1);
    expect(saves[0]?.body).toMatchObject({
      stops: [
        { type: "ORIGIN", name: "Memorial University" },
        { type: "WAYPOINT", name: "Farmers' Market" },
        { type: "DESTINATION", name: "Avalon Mall" },
      ],
    });
  });

  it("keeps a reopened history trip saved and prevents a duplicate save", async () => {
    const existing = savedTrip("COMPLETED");
    const api = installApi([existing]);
    const user = userEvent.setup();
    renderDashboard();

    await user.click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByText("Memorial University → Avalon Mall")).toBeVisible();
    expect(screen.getByText("COMPLETED")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Reopen" }));

    expect(await screen.findByText("Trip saved")).toBeVisible();
    expect(screen.getByText("completed")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Origin" })).toHaveValue("Memorial University");
    expect(screen.getByRole("combobox", { name: "Stop 1" })).toHaveValue("Farmers' Market");
    expect(screen.getByRole("combobox", { name: "Destination" })).toHaveValue("Avalon Mall");
    expect(screen.queryByRole("button", { name: "Save this trip" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Get directions" }));
    await waitFor(() => expect(screen.getByText("Trip saved")).toBeVisible());
    expect(screen.queryByRole("button", { name: "Save this trip" })).not.toBeInTheDocument();
    expect(api.calls.filter((call) => call.url === "/api/trips" && call.method === "POST")).toHaveLength(0);
  });

  it("records navigation start, intermediate stop arrival, completion, and restart after cancellation", async () => {
    const existing = savedTrip("CANCELLED");
    const api = installApi([existing]);
    const user = userEvent.setup();
    renderDashboard();

    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(await screen.findByRole("button", { name: "Reopen" }));
    expect(await screen.findByText("Trip saved")).toBeVisible();

    await user.click(screen.getByLabelText("Development driving simulator"));
    fireEvent.change(screen.getByLabelText("Simulator speed"), { target: { value: "120" } });
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Start navigation" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const statusUpdates = () =>
      api.calls
        .filter((call) => call.method === "PATCH" && call.url === `/api/trips/${existing.tripId}`)
        .map((call) => call.body);
    await act(async () => {
      await Promise.resolve();
    });
    expect(statusUpdates()).toContainEqual({ status: "IN_PROGRESS" });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });

    expect(statusUpdates()).toContainEqual({ visitedStopPosition: 1 });
    expect(statusUpdates()).toContainEqual({ status: "COMPLETED" });
    expect(screen.getByText("Destination reached")).toBeVisible();
  });

  it("marks an ended navigation as cancelled and allows navigation to restart", async () => {
    const existing = savedTrip("PLANNED");
    const api = installApi([existing]);
    const user = userEvent.setup();
    renderDashboard();
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(await screen.findByRole("button", { name: "Reopen" }));
    expect(await screen.findByText("Trip saved")).toBeVisible();

    await user.click(screen.getByLabelText("Development driving simulator"));
    await user.click(screen.getByRole("button", { name: "Start navigation" }));
    await waitFor(() =>
      expect(api.calls.some((call) => call.method === "PATCH" && JSON.stringify(call.body) === JSON.stringify({ status: "IN_PROGRESS" }))).toBe(true),
    );
    await user.click(screen.getByRole("button", { name: "End navigation" }));
    await waitFor(() =>
      expect(api.calls.some((call) => call.method === "PATCH" && JSON.stringify(call.body) === JSON.stringify({ status: "CANCELLED" }))).toBe(true),
    );

    await user.click(screen.getByRole("button", { name: "Start navigation" }));
    await waitFor(() => {
      const starts = api.calls.filter(
        (call) => call.method === "PATCH" && JSON.stringify(call.body) === JSON.stringify({ status: "IN_PROGRESS" }),
      );
      expect(starts).toHaveLength(2);
    });
    expect(screen.queryByText(/could not be marked/)).not.toBeInTheDocument();
  });
});
