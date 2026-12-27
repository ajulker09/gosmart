import { type FormEvent, type RefObject, useEffect, useRef, useState } from "react";
import type { AiChatResponse, ClarificationOption, PlanningPhase, LocationResult, SavedTrip, TripProposal } from "@gosmart/shared";
import { confirmProposal, rejectProposal, sendChatMessage, type ChatLocationPayload } from "../../api/ai";
import { ApiError } from "../../api/auth";
import { requestBrowserLocation } from "../map/geolocation";
import { TripProposalActions, TripProposalCard } from "./TripProposalCard";

const progressText: Record<PlanningPhase, string> = {
  understanding: "Understanding your request…",
  locations: "Searching for locations…",
  routes: "Calculating routes…",
  constraints: "Checking constraints…",
  replanning: "Checking the results…",
};

const optionIcons: Record<ClarificationOption["kind"], string> = {
  place: "M12 21s7-6.2 7-11.5a7 7 0 1 0-14 0C5 14.8 12 21 12 21Zm0-9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  closest: "M12 3v3M12 18v3M3 12h3M18 12h3M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
  delegate: "M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2Z",
  route: "M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 17h7a3 3 0 0 0 0-6H9a2 2 0 0 1 0-4h7",
  conflict: "M12 4 2.5 20h19L12 4ZM12 10v4M12 17h.01",
};

const planningIntents = new Set(["plan_trip", "modify_trip", "clarification"]);

interface ChatMessage {
  options?: ClarificationOption[];
  id: number;
  role: "user" | "assistant";
  text: string;
}

function proposalKey(proposal: TripProposal) {
  return `${proposal.proposalId}:${proposal.revision}`;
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

export function AiChatPanel({ currentLocation = null, onProposalChange = () => undefined, onTripConfirmed = () => undefined, onDirections, dismissalRef }: {
  onDirections?: (query: string) => void;
  currentLocation?: LocationResult | null;
  onProposalChange?: (proposal: TripProposal | null) => void;
  onTripConfirmed?: (trip: SavedTrip) => void;
  dismissalRef?: RefObject<(() => void) | null>;
} = {}) {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [progress, setProgress] = useState<PlanningPhase | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const nextMessageId = useRef(0);
  const transcript = useRef<HTMLDivElement>(null);
  const [proposal, setProposal] = useState<TripProposal | null>(null);
  const proposalRef = useRef<TripProposal | null>(null);
  const [proposalStatus, setProposalStatus] = useState<"idle" | "working">("idle");
  const confirming = useRef(false);
  const [destinationQuery, setDestinationQuery] = useState("");
  const active = useRef<AbortController | null>(null);
  const retryMessage = useRef<string | null>(null);
  const settledProposals = useRef(new Map<string, "discarded" | "confirmed">());
  const pendingRejection = useRef<Promise<void> | null>(null);
  const interruptedPlanning = useRef(false);
  const callbacks = useRef({ onProposalChange, onTripConfirmed });
  const gpsLocationRef = useRef<ChatLocationPayload | null>(null);

  useEffect(() => {
    callbacks.current = { onProposalChange, onTripConfirmed };
  });

  useEffect(() => {
    const panel = transcript.current;
    if (!panel) return;
    const latest = panel.querySelector("ol > li:last-child");
    const card = panel.querySelector<HTMLElement>("[aria-label='AI trip proposal']");
    if (card && latest) {
      const message = latest as HTMLElement;
      const fitsBoth = card.offsetTop + card.offsetHeight - message.offsetTop <= panel.clientHeight;
      const hasOptions = message.querySelector("button") !== null;
      const top = (fitsBoth || isLoading || hasOptions ? message.offsetTop : card.offsetTop) - 12;
      panel.scrollTop = Math.max(0, Math.min(top, panel.scrollHeight - panel.clientHeight));
      return;
    }
    panel.scrollTop = latest && latest.clientHeight > panel.clientHeight
      ? (latest as HTMLElement).offsetTop - 12
      : panel.scrollHeight;
  }, [messages, progress, isLoading, proposal]);

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  useEffect(() => {
    if (currentLocation?.resultType === "gps") {
      gpsLocationRef.current = toChatLocation(currentLocation);
    }
  }, [currentLocation]);

  function showProposal(next: TripProposal | null) {
    proposalRef.current = next;
    setProposal(next);
  }

  function clearOptions() {
    setMessages(current => current.map(item => item.options?.length ? { ...item, options: [] } : item));
  }

  function releaseProposal(target: TripProposal) {
    const key = proposalKey(target);
    if (settledProposals.current.get(key) === "confirmed") return;
    settledProposals.current.set(key, "discarded");
    const request = (pendingRejection.current ?? Promise.resolve())
      .then(() => rejectProposal(target))
      .catch(() => undefined)
      .finally(() => {
        if (pendingRejection.current === request) pendingRejection.current = null;
      });
    pendingRejection.current = request;
  }

  function discardProposal() {
    const current = proposalRef.current;
    if (!current) return;
    releaseProposal(current);
    showProposal(null);
    clearOptions();
    callbacks.current.onProposalChange(null);
  }

  function stopPlanning() {
    const controller = active.current;
    if (!controller) return false;
    active.current = null;
    controller.abort();
    interruptedPlanning.current = true;
    setIsLoading(false);
    setProgress(null);
    return true;
  }

  function handleCancel() {
    if (!stopPlanning()) return;
    if (retryMessage.current) setInput(retryMessage.current);
    discardProposal();
    setError("Planning cancelled. You can retry or use Directions.");
  }

  useEffect(() => {
    if (!dismissalRef) return;
    dismissalRef.current = () => {
      stopPlanning();
      setNotice(null);
      const current = proposalRef.current;
      if (current) {
        releaseProposal(current);
        showProposal(null);
      }
      clearOptions();
    };
    return () => { dismissalRef.current = null; };
  }, [dismissalRef]);

  async function resolveLocationIfNeeded(message: string, response: AiChatResponse, signal: AbortSignal) {
    if (!response.locationRequest) return response;
    const location = await requestBrowserLocation();
    signal.throwIfAborted();
    const onProgress = (phase: PlanningPhase) => { if (!signal.aborted) setProgress(phase); };
    if (location.status !== "granted") {
      gpsLocationRef.current = null;
      return sendChatMessage(message, null, {
        signal, onProgress, continuePlanning: true,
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
      signal, onProgress, continuePlanning: true,
      locationStatus: "granted",
    });
  }

  function applyResponseProposal(response: AiChatResponse) {
    const next = response.proposal;
    const wasInterrupted = interruptedPlanning.current;
    interruptedPlanning.current = false;
    if (!next) {
      if (proposalRef.current) {
        settledProposals.current.set(proposalKey(proposalRef.current), "discarded");
        showProposal(null);
        callbacks.current.onProposalChange(null);
      }
      return;
    }
    const key = proposalKey(next);
    const settled = settledProposals.current.get(key);
    const staleEcho = wasInterrupted && !proposalRef.current && !planningIntents.has(response.intent);
    if (settled || staleEcho) {
      if (settled !== "confirmed") releaseProposal(next);
      if (proposalRef.current) {
        releaseProposal(proposalRef.current);
        showProposal(null);
        callbacks.current.onProposalChange(null);
      }
      return;
    }
    showProposal(next);
    callbacks.current.onProposalChange(next);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submit(input.trim());
  }

  async function submit(message: string, optionId?: string) {
    if (!message || active.current || confirming.current) return;
    setProgress(null);

    setMessages((current) => [
      ...current,
      { id: nextMessageId.current++, role: "user", text: message },
    ]);
    const controller = new AbortController();
    active.current = controller;
    retryMessage.current = optionId ? null : message;
    const isCurrent = () => active.current === controller && !controller.signal.aborted;
    setDestinationQuery("");
    if (!optionId) setInput("");
    setError(null);
    setNotice(null);
    setIsLoading(true);

    try {
      if (pendingRejection.current) {
        await pendingRejection.current;
        if (!isCurrent()) return;
      }
      const initial = await sendChatMessage(message, gpsLocationRef.current, {
        signal: controller.signal,
        onProgress: (phase) => { if (isCurrent()) setProgress(phase); },
        ...(optionId ? { optionId } : {}),
      });
      const response = isCurrent() ? await resolveLocationIfNeeded(message, initial, controller.signal) : initial;
      if (!isCurrent()) {
        const stale = response.proposal;
        if (stale && (!proposalRef.current || proposalKey(stale) !== proposalKey(proposalRef.current))) {
          releaseProposal(stale);
        }
        return;
      }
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
      applyResponseProposal(response);
    } catch (requestError) {
      if (!isCurrent()) return;
      interruptedPlanning.current = true;
      if (!optionId) setInput(message);
      if (requestError instanceof Error && "destinationQuery" in requestError && typeof requestError.destinationQuery === "string") {
        setDestinationQuery(requestError.destinationQuery);
      }
      setError(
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
    const target = proposalRef.current;
    if (!target || confirming.current || active.current) return;
    if (target.feasibility === "infeasible" || (target.canConfirm === false && !acknowledgeUnknownConstraints)) return;
    confirming.current = true;
    setProposalStatus("working"); setError(null);
    try {
      const trip = await confirmProposal(target, acknowledgeUnknownConstraints);
      settledProposals.current.set(proposalKey(target), "confirmed");
      if (proposalRef.current !== target) return;
      callbacks.current.onTripConfirmed(trip);
      showProposal(null);
      clearOptions();
      setNotice("Trip confirmed and saved.");
    }
    catch (requestError) {
      if (proposalRef.current !== target) return;
      if (requestError instanceof ApiError && (requestError.status === 404 || requestError.message === "Proposal is stale or expired")) {
        discardProposal();
      }
      setError(requestError instanceof Error ? requestError.message : "Trip confirmation failed.");
    }
    finally {
      confirming.current = false;
      setProposalStatus("idle");
    }
  }

  function handleReject() {
    if (!proposalRef.current || confirming.current || active.current) return;
    setError(null);
    discardProposal();
    setNotice("Trip proposal discarded.");
  }

  const busy = isLoading || proposalStatus === "working";

  return (
    <section aria-label="AI Chat" className="flex h-full min-h-0 flex-col bg-white">
      <div ref={transcript} aria-live="polite" className="relative min-h-0 flex-1 overflow-y-auto bg-slate-50/60 px-3 py-3 sm:px-4 sm:py-4">
        {messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-center">
            <div className="max-w-xs">
              <span className="mx-auto grid h-11 w-11 place-items-center rounded-xl border border-blue-100 bg-white text-blue-600 shadow-card">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z" />
                  <path d="M8 10h.01M12 10h.01M16 10h.01" />
                </svg>
              </span>
              <h2 className="mt-4 text-base font-semibold tracking-tight text-slate-900">Plan with GoSmart</h2>
              <p className="mt-1.5 text-sm leading-6 text-slate-500">
                Ask for a route, a nearby stop, or a change to the current trip.
              </p>
            </div>
          </div>
        ) : (
          <ol className="space-y-3">
            {messages.map((message) => (
              <li key={message.id} className={`flex flex-col ${message.role === "user" ? "items-end" : "items-start"}`}>
                <div
                  className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm leading-6 break-words ${
                    message.role === "user"
                      ? "rounded-br-md bg-blue-600 text-white"
                      : "rounded-bl-md border border-slate-200 bg-white text-slate-800 shadow-xs"
                  }`}
                >
                  <span className="sr-only">{message.role === "user" ? "You" : "GoSmart"}: </span>
                  {message.text}
                </div>
                {message.options?.length ? (
                  <div className="mt-2 grid w-full gap-2">
                    {message.options.map(option => (
                      <button key={option.id} type="button"
                        disabled={busy || message.id !== messages.at(-1)?.id}
                        onClick={() => void submit(option.label, option.id)}
                        className="group flex w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left shadow-xs transition-colors hover:border-blue-400 hover:bg-blue-50/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:border-slate-200 disabled:hover:bg-white">
                        <span aria-hidden="true" className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${option.kind === "conflict" ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-blue-600"}`}>
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            <path d={optionIcons[option.kind]} />
                          </svg>
                        </span>
                        <span className="min-w-0 flex-1 break-words">
                          <span className="block text-sm leading-5 font-medium text-slate-900">{option.label}</span>
                          <span className="mt-0.5 block text-xs leading-5 text-slate-500">{option.description}</span>
                        </span>
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="mt-2 h-4 w-4 shrink-0 text-slate-300 group-hover:text-blue-500" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="m9 6 6 6-6 6" />
                        </svg>
                      </button>
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
            {isLoading ? (
              <li className="flex w-fit max-w-full items-center gap-2.5 rounded-2xl rounded-bl-md border border-slate-200 bg-white py-2 pr-2 pl-3.5 text-sm text-slate-600 shadow-xs">
                <span aria-hidden="true" className="spinner text-blue-600" />
                <span className="min-w-0">{progress ? progressText[progress] : "GoSmart is responding…"}</span>
                <button type="button" className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600" onClick={handleCancel}>Cancel</button>
              </li>
            ) : null}
          </ol>
        )}
        {proposal ? <TripProposalCard proposal={proposal} /> : null}
      </div>
      <form onSubmit={(event) => void handleSubmit(event)} className="shrink-0 border-t border-slate-200 bg-white px-3 py-2.5 sm:px-4 sm:py-3">
        {proposal ? (
          <TripProposalActions
            proposal={proposal}
            disabled={busy}
            isWorking={proposalStatus === "working"}
            onConfirm={(acknowledge) => void handleConfirm(acknowledge)}
            onReject={handleReject}
          />
        ) : null}
        {notice ? <p role="status" className="mb-2.5 rounded-lg bg-slate-100 px-3 py-2 text-[13px] text-slate-700">{notice}</p> : null}
        {error ? <p role="alert" className="alert-error mb-2.5">{error}</p> : null}
        {onDirections && (destinationQuery || error) ? (
          <button type="button" className="btn mb-2 w-full bg-slate-100 py-1.5 text-[13px] text-slate-700 hover:bg-slate-200" onClick={() => onDirections(destinationQuery)}>
            {destinationQuery ? "Search destination in Directions" : "Open Directions"}
          </button>
        ) : null}
        <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-1.5 pl-3.5 shadow-xs transition-colors focus-within:border-blue-600 focus-within:ring-3 focus-within:ring-blue-100">
          <input
            aria-label="Message GoSmart"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            maxLength={2_000}
            disabled={isLoading}
            placeholder="Ask GoSmart…"
            className="min-w-0 flex-1 bg-transparent py-1 text-sm text-slate-900 outline-none placeholder:text-slate-400 disabled:text-slate-500"
          />
          <button
            type="submit"
            aria-label="Send message"
            disabled={busy || !input.trim()}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-blue-600 text-white transition-colors hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 19V5M6 11l6-6 6 6" />
            </svg>
          </button>
        </div>
        <p className="mt-2 hidden text-center text-[11px] text-slate-400 sm:block">GoSmart keeps this conversation while you plan.</p>
      </form>
    </section>
  );
}
