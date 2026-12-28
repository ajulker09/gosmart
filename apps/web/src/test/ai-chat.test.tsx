import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AiChatPanel } from "../components/dashboard/AiChatPanel";
import { CHAT_URL, CONVERSATION_ID, withConversations } from "./conversation.mock";

describe("AI chat", () => {
  it("displays structured choices, sends the ID once and disables old buttons", async () => {
    const reply = { message: "Which library?", intent: "plan_trip", clarificationQuestion: "Which library?",
      proposal: null, locationRequest: null, tripIntent: {} };
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({
      ...reply, options: [{ id: "choice-1", label: "Central", description: "Main Street", kind: "place" }],
    })).mockResolvedValueOnce(Response.json({ ...reply, message: "Selected Central" }));
    vi.stubGlobal("fetch", withConversations(fetcher));
    const user = userEvent.setup();
    render(<AiChatPanel />);
    await screen.findByRole("textbox", { name: "Message GoSmart" });
    await user.type(screen.getByRole("textbox"), "Find a library");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    const choice = await screen.findByRole("button", { name: /Central.*Main Street/ });
    await user.dblClick(choice);
    expect(await screen.findByText("Selected Central")).toBeVisible();
    expect(choice).toBeDisabled();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[1]![1].body).optionId).toBe("choice-1");
  });
  it("posts a message and displays the genuine response payload", async () => {
    let resolveRequest: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    vi.stubGlobal("fetch", withConversations(fetchMock));
    const user = userEvent.setup();
    render(<AiChatPanel />);
    await screen.findByRole("textbox", { name: "Message GoSmart" });

    const input = screen.getByRole("textbox", { name: "Message GoSmart" });
    const send = screen.getByRole("button", { name: "Send message" });
    expect(send).toBeDisabled();

    await user.type(input, "Help me plan a trip");
    await user.click(send);

    expect(screen.getByText("Help me plan a trip")).toBeVisible();
    expect(screen.getByText("GoSmart is responding…")).toBeVisible();
    expect(input).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledWith(
      CHAT_URL,
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
      }),
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      message: "Help me plan a trip", currentLocation: null, expectedRevision: 0, requestId: expect.any(String),
    });

    resolveRequest?.(
      new Response(JSON.stringify({ message: "I hear you. Let's get started.", intent: "plan_trip", tripIntent: {}, clarificationQuestion: null, proposal: null, locationRequest: null }), {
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
      withConversations(vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ error: "AI response timed out. Please try again." }), {
          status: 504,
          headers: { "Content-Type": "application/json" },
        }),
      )),
    );
    const user = userEvent.setup();
    render(<AiChatPanel />);
    await screen.findByRole("textbox", { name: "Message GoSmart" });

    await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), "Hello");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "AI response timed out. Please try again.",
    );
    expect(screen.getByRole("textbox", { name: "Message GoSmart" })).toBeEnabled();
  });

  it("preserves a timed-out request and offers the destination as search text", async () => {
    const onDirections = vi.fn();
    vi.stubGlobal("fetch", withConversations(vi.fn().mockResolvedValue(Response.json({
      error: "AI response timed out.", destinationQuery: "Central Library",
    }, { status: 504 }))));
    const user = userEvent.setup();
    render(<AiChatPanel onDirections={onDirections} />);
    await screen.findByRole("textbox", { name: "Message GoSmart" });
    const input = screen.getByRole("textbox", { name: "Message GoSmart" });
    await user.type(input, "Drive to Central Library");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByRole("alert");
    expect(input).toHaveValue("Drive to Central Library");
    await user.click(screen.getByRole("button", { name: "Search destination in Directions" }));
    expect(onDirections).toHaveBeenCalledWith("Central Library");
  });

  it("requests browser location only after chat consent and resumes automatically", async () => {
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>((success) => {
      success({
        coords: {
          accuracy: 12,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          latitude: 45.5017,
          longitude: -73.5673,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
    });
    Object.defineProperty(window.navigator, "geolocation", {
      configurable: true,
      value: { clearWatch: vi.fn(), getCurrentPosition, watchPosition: vi.fn() },
    });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        message: "Can I use your current location?",
        intent: "plan_trip",
        tripIntent: {},
        clarificationQuestion: "Can I use your current location?",
        proposal: null,
        locationRequest: null,
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        message: "Requesting your location from the browser.",
        intent: "clarification",
        tripIntent: {},
        clarificationQuestion: null,
        proposal: null,
        locationRequest: { purpose: "origin" },
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        message: "Here's a route from Current location to the museum.",
        intent: "plan_trip",
        tripIntent: {},
        clarificationQuestion: null,
        proposal: null,
        locationRequest: null,
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", withConversations(fetchMock));
    const user = userEvent.setup();
    render(<AiChatPanel />);
    await screen.findByRole("textbox", { name: "Message GoSmart" });
    await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), "Take me to the museum");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("Can I use your current location?")).toBeVisible();
    expect(getCurrentPosition).not.toHaveBeenCalled();
    await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), "Yes");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("Here's a route from Current location to the museum.")).toBeVisible();
    expect(getCurrentPosition).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenNthCalledWith(3, CHAT_URL, expect.objectContaining({
      body: expect.stringContaining("\"continuePlanning\":true"),
    }));
  });

  it("resumes planning after location permission is denied", async () => {
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>((_success, error) => {
      error?.({
        code: 1,
        message: "denied",
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      });
    });
    Object.defineProperty(window.navigator, "geolocation", {
      configurable: true,
      value: { clearWatch: vi.fn(), getCurrentPosition, watchPosition: vi.fn() },
    });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        message: "I need your current location to start from where you are.",
        intent: "plan_trip",
        tripIntent: {},
        clarificationQuestion: null,
        proposal: null,
        locationRequest: { purpose: "origin" },
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        message: "I couldn't access your current location. Where should I start?",
        intent: "plan_trip",
        tripIntent: {},
        clarificationQuestion: "I couldn't access your current location. Where should I start?",
        proposal: null,
        locationRequest: null,
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", withConversations(fetchMock));
    const user = userEvent.setup();
    render(<AiChatPanel />);
    await screen.findByRole("textbox", { name: "Message GoSmart" });
    await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), "Take me to the museum");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("I couldn't access your current location. Where should I start?")).toBeVisible();
    expect(fetchMock).toHaveBeenNthCalledWith(2, CHAT_URL, expect.objectContaining({
      body: expect.stringContaining("\"locationStatus\":\"denied\""),
    }));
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
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: "Review this proposal.", intent: "plan_trip", tripIntent: {}, clarificationQuestion: null, proposal, locationRequest: null }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ trip, proposalId: proposal.proposalId, revision: 1 }), { status: 201, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", withConversations(fetchMock));
    const confirmed = vi.fn(); const user = userEvent.setup();
    render(<AiChatPanel onTripConfirmed={confirmed} />);
    await screen.findByRole("textbox", { name: "Message GoSmart" });
    await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), "Plan to the airport");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await user.click(await screen.findByRole("button", { name: "Confirm trip" }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, `/api/conversations/${CONVERSATION_ID}/proposals/${proposal.proposalId}/confirm`, expect.objectContaining({ body: JSON.stringify({ revision: 1 }) }));
    expect(confirmed).toHaveBeenCalledWith(expect.objectContaining({ tripId: "trip-1" }));
  });

  it("does not offer ordinary confirmation for an infeasible constrained proposal", async () => {
    const proposal = {
      proposalId: "10000000-0000-4000-8000-000000000001", revision: 1,
      expiresAt: "2099-01-01T00:00:00.000Z",
      origin: { id: "a", label: "Home", latitude: 47, longitude: -52, resultType: "verified", estimatedStopDurationSeconds: 0 },
      destination: { id: "b", label: "Airport", latitude: 48, longitude: -53, resultType: "verified", estimatedStopDurationSeconds: 0 },
      waypoints: [], route: { geometry: { type: "MultiLineString", coordinates: [[[-52, 47], [-53, 48]]] }, distanceMeters: 1000, durationSeconds: 300, legs: [] },
      totalDistanceMeters: 1000, estimatedDrivingDurationSeconds: 300,
      estimatedStopDurationSeconds: 0, assumptions: [], unresolvedConstraints: [], explanation: "Deadline missed",
      feasibility: "infeasible", canConfirm: false,
      conflicts: [{ constraintId: "d", constraintType: "arrival_deadline", explanation: "Estimated arrival is after the deadline.", alternatives: [] }],
      constraintEvaluations: [{ constraintId: "d", constraintType: "arrival_deadline", strength: "hard", requiredValue: "10:00 AM", actualValue: "10:15 AM", status: "violated", evidence: [], explanation: "Estimated arrival is after the deadline." }],
    };
    vi.stubGlobal("fetch", withConversations(vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ message: "The deadline cannot be met.", intent: "plan_trip", tripIntent: {}, clarificationQuestion: null, proposal, locationRequest: null }), { status: 200, headers: { "Content-Type": "application/json" } }))));
    const user = userEvent.setup();
    render(<AiChatPanel />);
    await screen.findByRole("textbox", { name: "Message GoSmart" });
    await user.type(screen.getByRole("textbox", { name: "Message GoSmart" }), "Arrive by 10");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("Estimated arrival is after the deadline.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Confirm trip" })).toBeNull();
  });
});
