import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { computeRoute } from "../api/routes";
import { PlaceSearchPanel } from "../features/places/PlaceSearchPanel";
import { RouteSummary } from "../features/routes/RouteSummary";
import { AuthContext } from "../features/auth/AuthContext";
import { DashboardPage } from "../pages/DashboardPage";
import { Map } from "./maplibre.mock";

const origin = {
  id: "origin",
  label: "Memorial University",
  latitude: 47.5724,
  longitude: -52.7322,
  resultType: "amenity",
};
const stop = {
  id: "stop",
  label: "St. John's Farmers' Market",
  latitude: 47.555,
  longitude: -52.75,
  resultType: "amenity",
};
const destination = {
  id: "destination",
  label: "Avalon Mall",
  latitude: 47.5618,
  longitude: -52.7544,
  resultType: "amenity",
};
const route = {
  geometry: {
    type: "MultiLineString" as const,
    coordinates: [
      [
        [-52.7322, 47.5724],
        [-52.7544, 47.5618],
      ],
    ],
  },
  distanceMeters: 4250,
  durationSeconds: 690,
  legs: [
    {
      distanceMeters: 4250,
      durationSeconds: 690,
      instructions: [
        {
          text: "Drive west on Elizabeth Avenue.",
          distanceMeters: 850,
          durationSeconds: 120,
        },
        {
          text: "Turn left onto Kenmount Road.",
          distanceMeters: 3400,
          durationSeconds: 570,
        },
      ],
    },
  ],
};

describe("route planner", () => {
  it("posts ordered locations and validates the normalized route response", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ route }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      computeRoute({ origin, destination, waypoints: [stop] }),
    ).resolves.toEqual(route);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/routes/compute",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify({
          origin: { latitude: origin.latitude, longitude: origin.longitude },
          destination: {
            latitude: destination.latitude,
            longitude: destination.longitude,
          },
          waypoints: [
            { latitude: stop.latitude, longitude: stop.longitude },
          ],
        }),
      }),
    );
  });

  it("supports adding, removing, and reordering intermediate stops", async () => {
    const user = userEvent.setup();
    const onAddWaypoint = vi.fn();
    const onRemoveWaypoint = vi.fn();
    const onMoveWaypoint = vi.fn();
    const onGetDirections = vi.fn();
    render(
      <PlaceSearchPanel
        origin={origin}
        destination={destination}
        onOriginChange={vi.fn()}
        onDestinationChange={vi.fn()}
        waypoints={[
          { id: "first", location: stop },
          { id: "second", location: origin },
        ]}
        onAddWaypoint={onAddWaypoint}
        onRemoveWaypoint={onRemoveWaypoint}
        onMoveWaypoint={onMoveWaypoint}
        onWaypointChange={vi.fn()}
        onGetDirections={onGetDirections}
        canGetDirections
        isRouting={false}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Add stop/ }));
    await user.click(screen.getByRole("button", { name: "Move stop 1 down" }));
    await user.click(screen.getByRole("button", { name: "Remove stop 2" }));
    await user.click(screen.getByRole("button", { name: "Get directions" }));

    expect(onAddWaypoint).toHaveBeenCalledOnce();
    expect(onMoveWaypoint).toHaveBeenCalledWith("first", 1);
    expect(onRemoveWaypoint).toHaveBeenCalledWith("second");
    expect(onGetDirections).toHaveBeenCalledOnce();
  });

  it("shows route distance, travel time, and turn-by-turn instructions", () => {
    render(<RouteSummary route={route} />);

    expect(screen.getByText("4.3 km")).toBeVisible();
    expect(screen.getByText("12 min")).toBeVisible();
    expect(screen.getByText("Drive west on Elizabeth Avenue.")).toBeVisible();
    expect(screen.getByText("Turn left onto Kenmount Road.")).toBeVisible();
  });

  it("invalidates a calculated route when a selected location changes", async () => {
    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = String(input);
      if (url.includes("autocomplete") && url.includes("Memorial")) {
        return Promise.resolve(
          new Response(JSON.stringify({ locations: [origin] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url.includes("autocomplete") && url.includes("Avalon")) {
        return Promise.resolve(
          new Response(JSON.stringify({ locations: [destination] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url === "/api/conversations") return Promise.resolve(Response.json({ conversations: [], nextCursor: null }));
      if (url === "/api/routes/compute") {
        return Promise.resolve(
          new Response(JSON.stringify({ route }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(
      <AuthContext.Provider
        value={{
          user: { userId: "user", name: "Route User", email: "route@example.com" },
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

    await user.type(screen.getByRole("combobox", { name: "Origin" }), "Memorial");
    await user.click(await screen.findByRole("option", { name: /Memorial University/ }));
    await user.type(screen.getByRole("combobox", { name: "Destination" }), "Avalon");
    await user.click(await screen.findByRole("option", { name: /Avalon Mall/ }));
    await user.click(screen.getByRole("button", { name: "Get directions" }));

    expect(await screen.findByRole("region", { name: "Route directions" })).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "AI Chat" }));
    expect(screen.getByRole("heading", { name: "Plan with GoSmart" })).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Directions" }));
    expect(screen.getByRole("region", { name: "Route directions" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Destination" })).toHaveValue(
      destination.label,
    );
    await user.type(screen.getByRole("combobox", { name: "Destination" }), " changed");
    expect(screen.queryByRole("region", { name: "Route directions" })).not.toBeInTheDocument();
  });
});
