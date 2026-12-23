import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AiChatPanel } from "../components/dashboard/AiChatPanel";

describe("AI chat", () => {
  it("posts a message and displays the genuine response payload", async () => {
    let resolveRequest: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<AiChatPanel />);

    const input = screen.getByRole("textbox", { name: "Message GoSmart" });
    const send = screen.getByRole("button", { name: "Send message" });
    expect(send).toBeDisabled();

    await user.type(input, "Help me plan a trip");
    await user.click(send);

    expect(screen.getByText("Help me plan a trip")).toBeVisible();
    expect(screen.getByText("GoSmart is responding…")).toBeVisible();
    expect(input).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/ai/chat",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify({ message: "Help me plan a trip", currentLocation: null }),
      }),
    );

    resolveRequest?.(
      new Response(JSON.stringify({ message: "I hear you. Let's get started.", intent: "plan_trip", tripIntent: {}, clarificationQuestion: null, proposal: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect(await screen.findByText("I hear you. Let's get started.")).toBeVisible();
    expect(input).toBeEnabled();
  });

  it("shows safe API errors and lets the user try again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ error: "AI response timed out. Please try again." }), {
          status: 504,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const user = userEvent.setup();
    render(<AiChatPanel />);

    await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), "Hello");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "AI response timed out. Please try again.",
    );
    expect(screen.getByRole("textbox", { name: "Message GoSmart" })).toBeEnabled();
  });

  it("shows a proposal and persists it only after explicit confirmation", async () => {
    const proposal = {
      proposalId: "10000000-0000-4000-8000-000000000001", revision: 1,
      expiresAt: "2099-01-01T00:00:00.000Z",
      origin: { id: "a", label: "Home", latitude: 47, longitude: -52, resultType: "verified", estimatedStopDurationSeconds: 0 },
      destination: { id: "b", label: "Airport", latitude: 48, longitude: -53, resultType: "verified", estimatedStopDurationSeconds: 0 },
      waypoints: [], route: { geometry: { type: "MultiLineString", coordinates: [[[-52, 47], [-53, 48]]] }, distanceMeters: 1000, durationSeconds: 300, legs: [] },
      totalDistanceMeters: 1000, estimatedDrivingDurationSeconds: 300,
      estimatedStopDurationSeconds: 0, assumptions: [], unresolvedConstraints: [], explanation: "Verified proposal",
    };
    const trip = { tripId: "trip-1", status: "PLANNED", totalDistanceMeters: 1000, estimatedDurationSeconds: 300, createdAt: "now", updatedAt: "now", completedAt: null, stops: [] };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: "Review this proposal.", intent: "plan_trip", tripIntent: {}, clarificationQuestion: null, proposal }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ trip, proposalId: proposal.proposalId, revision: 1 }), { status: 201, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const confirmed = vi.fn(); const user = userEvent.setup();
    render(<AiChatPanel onTripConfirmed={confirmed} />);
    await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), "Plan to the airport");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await user.click(await screen.findByRole("button", { name: "Confirm trip" }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, `/api/ai/proposals/${proposal.proposalId}/confirm`, expect.objectContaining({ body: JSON.stringify({ revision: 1 }) }));
    expect(confirmed).toHaveBeenCalledWith(expect.objectContaining({ tripId: "trip-1" }));
  });
});
