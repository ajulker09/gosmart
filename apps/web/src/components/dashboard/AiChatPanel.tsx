import { type FormEvent, useEffect, useRef, useState } from "react";
import type { ClarificationOption, PlanningPhase, LocationResult, SavedTrip, TripProposal } from "@gosmart/shared";
import { confirmProposal, rejectProposal, sendChatMessage, type ChatLocationPayload } from "../../api/ai";
import { requestBrowserLocation } from "../map/geolocation";

const progressText: Record<PlanningPhase, string> = {
  understanding: "Understanding your request…",
  locations: "Searching for locations…",
  routes: "Calculating routes…",
  constraints: "Checking constraints…",
  replanning: "Revising the plan…",
};

const icons = { place: "⌖", closest: "◎", delegate: "✦", route: "↗", conflict: "⚠" };

interface ChatMessage {
  options?: ClarificationOption[];
  id: number;
  role: "user" | "assistant";
  text: string;
}

function formatProposalClock(iso: string, timeZone?: string | null): string {
  const date = new Date(iso);
  try {
    return new Intl.DateTimeFormat([], {
      ...(timeZone ? { timeZone } : {}),
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
}

function toChatLocation(
  location: LocationResult,
  extras: { capturedAt?: string; accuracyMeters?: number } = {},
): ChatLocationPayload {
  return {
    id: location.id,
    label: location.label,
    latitude: location.latitude,
    longitude: location.longitude,
    resultType: location.resultType,
    ...(extras.capturedAt ? { capturedAt: extras.capturedAt } : {}),
    ...(extras.accuracyMeters === undefined ? {} : { accuracyMeters: extras.accuracyMeters }),
  };
}

export function AiChatPanel({ currentLocation = null, onProposalChange = () => undefined, onTripConfirmed = () => undefined, onDirections }: {
  onDirections?: (query: string) => void;
  currentLocation?: LocationResult | null;
  onProposalChange?: (proposal: TripProposal | null) => void;
  onTripConfirmed?: (trip: SavedTrip) => void;
} = {}) {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [progress, setProgress] = useState<PlanningPhase | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextMessageId = useRef(0);
  const transcript = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = transcript.current;
    if (!panel) return;
    const latest = panel.querySelector("li:last-child");
    panel.scrollTop = latest && latest.clientHeight > panel.clientHeight
      ? panel.scrollHeight - latest.clientHeight
      : panel.scrollHeight;
  }, [messages, progress, isLoading]);
  const [proposal, setProposal] = useState<TripProposal | null>(null);
  const [proposalStatus, setProposalStatus] = useState<"idle" | "working">("idle");
  const [destinationQuery, setDestinationQuery] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const gpsLocationRef = useRef<ChatLocationPayload | null>(null);

  useEffect(() => {
    if (currentLocation?.resultType === "gps") {
      gpsLocationRef.current = toChatLocation(currentLocation);
    }
  }, [currentLocation]);

  async function resolveLocationIfNeeded(message: string, response: Awaited<ReturnType<typeof sendChatMessage>>) {
    const signal = active.current!.signal;
    if (!response.locationRequest) return response;
    const location = await requestBrowserLocation();
    signal.throwIfAborted();
    if (location.status !== "granted") {
      return sendChatMessage(message, gpsLocationRef.current, {
        signal, onProgress: setProgress, continuePlanning: true,
        locationStatus: location.status,
      });
    }
    const payload = toChatLocation(
      {
        id: `gps:${location.position.latitude},${location.position.longitude}`,
        label: "Current location",
        latitude: location.position.latitude,
        longitude: location.position.longitude,
        resultType: "gps",
      },
      {
        capturedAt: location.capturedAt,
        ...(location.position.accuracyMeters === undefined
          ? {}
          : { accuracyMeters: location.position.accuracyMeters }),
      },
    );
    gpsLocationRef.current = payload;
    return sendChatMessage(message, payload, {
      signal, onProgress: setProgress, continuePlanning: true,
      locationStatus: "granted",
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submit(input.trim());
  }

  async function submit(message: string, optionId?: string) {
    if (!message || active.current || proposalStatus === "working") return;
    setProgress(null);

    setMessages((current) => [
      ...current,
      { id: nextMessageId.current++, role: "user", text: message },
    ]);
    const controller = new AbortController();
    active.current = controller;
    setDestinationQuery("");
    if (!optionId) setInput("");
    setError(null);
    setIsLoading(true);

    try {
      const initial = await sendChatMessage(message, gpsLocationRef.current, { signal: controller.signal, onProgress: setProgress, ...(optionId ? { optionId } : {}) });
      const response = await resolveLocationIfNeeded(message, initial);
      controller.signal.throwIfAborted();
      setDestinationQuery(response.destinationQuery ?? "");
      if (!optionId && response.destinationQuery && !response.clarificationQuestion) setInput(message);
      setMessages((current) => [
        ...current,
        {
          id: nextMessageId.current++,
          role: "assistant",
          text: response.message,
          options: response.options ?? [],
        },
      ]);
      setProposal(response.proposal);
      onProposalChange(response.proposal);
    } catch (requestError) {
      if (active.current !== controller) return;
      if (!optionId) setInput(message);
      if (requestError instanceof Error && "destinationQuery" in requestError && typeof requestError.destinationQuery === "string") {
        setDestinationQuery(requestError.destinationQuery);
      }
      setError(
        controller.signal.aborted ? "Planning cancelled. You can retry or use Directions." :
        requestError instanceof DOMException && requestError.name === "TimeoutError"
          ? "AI response timed out. Please try again."
          : requestError instanceof Error
            ? requestError.message
            : "AI chat is temporarily unavailable. Please try again.",
      );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setIsLoading(false);
      }
    }
  }

  async function handleConfirm(acknowledgeUnknownConstraints = false) {
    if (!proposal) return;
    if (proposal.feasibility === "infeasible" || (proposal.canConfirm === false && !acknowledgeUnknownConstraints)) return;
    setProposalStatus("working"); setError(null);
    try {
      const trip = await confirmProposal(proposal, acknowledgeUnknownConstraints);
      onTripConfirmed(trip);
      setProposal(null);
      setMessages(current => current.map(item => ({ ...item, options: [] })));
    }
    catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Trip confirmation failed."); }
    finally { setProposalStatus("idle"); }
  }

  async function handleReject() {
    if (!proposal) return;
    setProposalStatus("working"); setError(null);
    try {
      await rejectProposal(proposal);
      setProposal(null);
      onProposalChange(null);
      setMessages(current => current.map(item => ({ ...item, options: [] })));
    }
    catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Proposal rejection failed."); }
    finally { setProposalStatus("idle"); }
  }

  return (
    <section aria-label="AI Chat" className="flex h-full min-h-0 flex-col bg-white">
      <div ref={transcript} aria-live="polite" className="min-h-0 flex-1 overflow-y-auto p-4">
        {messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-center">
            <div className="max-w-xs">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-blue-50 text-blue-600">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z" />
                  <path d="M8 10h.01M12 10h.01M16 10h.01" />
                </svg>
              </span>
              <h2 className="mt-4 text-lg font-semibold text-slate-900">Plan with GoSmart</h2>
              <p className="mt-2 text-sm leading-6 text-slate-500">
                Ask for a route, a nearby stop, or a change to the current trip.
              </p>
            </div>
          </div>
        ) : (
          <ol className="space-y-3">
            {messages.map((message) => (
              <li
                key={message.id}
                className={`max-w-[85%] rounded-xl px-3 py-2 text-sm leading-6 ${
                  message.role === "user"
                    ? "ml-auto bg-blue-600 text-white"
                    : "bg-slate-100 text-slate-800"
                }`}
              >
                <span className="sr-only">{message.role === "user" ? "You" : "GoSmart"}: </span>
                {message.text}
                {message.options?.length ? (
                  <div className="mt-2 grid gap-2">
                    {message.options.map(option => (
                      <button key={option.id} type="button"
                        disabled={isLoading || proposalStatus === "working" || message.id !== messages.at(-1)?.id}
                        onClick={() => void submit(option.label, option.id)}
                        className="flex gap-2 rounded-lg border border-slate-200 bg-white p-3 text-left hover:border-blue-500 disabled:opacity-50">
                        <span aria-hidden="true" className="text-blue-700">{icons[option.kind]}</span>
                        <span className="min-w-0 break-words">
                          <span className="block font-medium">{option.label}</span>
                          <span className="block text-xs text-slate-600">{option.description}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
            {isLoading ? (
              <li className="w-fit rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-500">
                {progress ? progressText[progress] : "GoSmart is responding…"}
                <button type="button" className="ml-2 text-blue-700 underline" onClick={() => active.current?.abort()}>Cancel</button>
              </li>
            ) : null}
          </ol>
        )}
      </div>
      <form onSubmit={(event) => void handleSubmit(event)} className="max-h-[55%] shrink-0 overflow-y-auto border-t border-slate-200 bg-white p-4">
        {proposal ? (
          <section aria-label="AI trip proposal" className="mb-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">
            <p className="font-semibold text-slate-900">Trip proposal · revision {proposal.revision}</p>
            <p className="mt-1 text-slate-700">{proposal.origin.label} → {proposal.destination.label}</p>
            {proposal.waypoints.length > 0 ? (
              <p className="mt-1 text-xs text-slate-600">
                Stops: {proposal.waypoints.map((waypoint) => waypoint.name ?? waypoint.label).join(" · ")}
              </p>
            ) : null}
            <p className="mt-1 text-xs text-slate-600">{Math.round(proposal.totalDistanceMeters / 100) / 10} km · {Math.round(proposal.estimatedDrivingDurationSeconds / 60)} min driving</p>
            {proposal.estimatedTripDurationSeconds !== undefined ? (
              <p className="mt-1 text-xs text-slate-600">
                {Math.round(proposal.estimatedTripDurationSeconds / 60)} min total trip
                {proposal.estimatedArrivalAt ? ` · estimated arrival ${formatProposalClock(proposal.estimatedArrivalAt, proposal.timezone)}${proposal.timezone ? ` ${proposal.timezone}` : ""}` : ""}
              </p>
            ) : null}
            {proposal.stopDurations && proposal.stopDurations.length > 0 ? (
              <p className="mt-1 text-xs text-slate-600">
                Stops: {proposal.stopDurations.map((stop) => `${stop.name} ${Math.round(stop.durationSeconds / 60)} min${stop.isEstimate ? " estimate" : ""}`).join(" · ")}
              </p>
            ) : null}
            {proposal.detourDistanceMeters != null || proposal.detourDurationSeconds != null ? (
              <p className="mt-1 text-xs text-slate-600">
                Detour: {proposal.detourDistanceMeters != null ? `${Math.round(proposal.detourDistanceMeters / 100) / 10} km` : "—"}
                {proposal.detourDurationSeconds != null ? ` · ${Math.round(proposal.detourDurationSeconds / 60)} min extra driving` : ""}
              </p>
            ) : null}
            {proposal.constraintEvaluations && proposal.constraintEvaluations.length > 0 ? (
              <ul className="mt-2 space-y-1 text-xs text-slate-600">
                {proposal.constraintEvaluations.map((item) => (
                  <li key={item.constraintId}>{item.strength}: {item.explanation} ({item.status.replace("_", " ")})</li>
                ))}
              </ul>
            ) : null}
            {proposal.conflicts && proposal.conflicts.length > 0 ? (
              <p className="mt-2 text-xs text-red-700">{proposal.conflicts[0]?.explanation}</p>
            ) : null}
            {proposal.assumptions.length > 0 && (proposal.constraintEvaluations?.length ?? 0) > 0 ? (
              <p className="mt-1 text-xs text-slate-500">{proposal.assumptions.join(" ")}</p>
            ) : null}
            <div className="mt-3 flex gap-2">
              {proposal.feasibility === "infeasible" ? null : proposal.requiresUnknownAcknowledgement ? (
                <button type="button" disabled={isLoading || proposalStatus === "working"} onClick={() => void handleConfirm(true)} className="rounded-md bg-amber-600 px-3 py-2 font-medium text-white disabled:bg-slate-300">Acknowledge unverified constraints and confirm</button>
              ) : (
                <button type="button" disabled={isLoading || proposalStatus === "working"} onClick={() => void handleConfirm()} className="rounded-md bg-blue-600 px-3 py-2 font-medium text-white disabled:bg-slate-300">Confirm trip</button>
              )}
              <button type="button" disabled={isLoading || proposalStatus === "working"} onClick={() => void handleReject()} className="rounded-md border border-slate-300 bg-white px-3 py-2 font-medium text-slate-700 disabled:text-slate-400">Reject</button>
            </div>
          </section>
        ) : null}
        {onDirections && (destinationQuery || error) ? (
          <button type="button" className="mb-2 text-blue-700" onClick={() => onDirections(destinationQuery)}>
            {destinationQuery ? "Search destination in Directions" : "Open Directions"}
          </button>
        ) : null}
        {error ? <p role="alert" className="mb-2 text-sm text-red-700">{error}</p> : null}
        <div className="flex items-center gap-2 rounded-full border border-slate-300 bg-slate-50 p-1.5 pl-4 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500">
          <input
            aria-label="Message GoSmart"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            maxLength={2_000}
            disabled={isLoading}
            placeholder="Ask GoSmart…"
            className="min-w-0 flex-1 bg-transparent text-sm text-slate-800 outline-none placeholder:text-slate-400 disabled:text-slate-500"
          />
          <button
            type="submit"
            aria-label="Send message"
            disabled={isLoading || proposalStatus === "working" || !input.trim()}
            className="grid h-9 w-9 place-items-center rounded-full bg-blue-600 text-white transition hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m22 2-7 20-4-9-9-4Z" />
              <path d="M22 2 11 13" />
            </svg>
          </button>
        </div>
        <p className="mt-2 text-center text-xs text-slate-400">GoSmart keeps this conversation while you plan.</p>
      </form>
    </section>
  );
}
