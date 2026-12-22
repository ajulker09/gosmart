import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PlaceSearchField } from "../features/places/PlaceSearchField";

const location = {
  id: "avalon-mall",
  label: "Avalon Mall, 48 Kenmount Road, St. John's, NL, Canada",
  latitude: 47.5618,
  longitude: -52.7544,
  resultType: "amenity",
  name: "Avalon Mall",
};

describe("PlaceSearchField", () => {
  it("debounces autocomplete and returns the selected normalized location", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ locations: [location] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(
      <PlaceSearchField
        label="Origin"
        placeholder="Search"
        value={null}
        onSelect={onSelect}
      />,
    );

    await user.type(screen.getByRole("combobox", { name: "Origin" }), "Avalon");
    expect(fetchMock).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/places/autocomplete?q=Avalon&limit=5",
        expect.objectContaining({ credentials: "same-origin" }),
      ),
    );
    expect(await screen.findByRole("option", { name: /Avalon Mall/ })).toBeVisible();
    await user.click(screen.getByRole("option", { name: /Avalon Mall/ }));
    expect(onSelect).toHaveBeenCalledWith(location);
  });

  it("shows empty and safe failure states", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ locations: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Place search timed out" }), {
          status: 504,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(
      <PlaceSearchField
        label="Destination"
        placeholder="Search"
        value={null}
        onSelect={vi.fn()}
      />,
    );
    const input = screen.getByRole("combobox", { name: "Destination" });

    await user.type(input, "Nowhere");
    await waitFor(() => expect(screen.getByText("No places found.")).toBeVisible());

    await user.clear(input);
    await user.type(input, "Failure");
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Place search is unavailable",
      ),
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("timed out");
  });
});
