import { type FormEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ClarificationOption, ConversationDetail, ConversationMessageRecord, ConversationSummary, ConversationTurnResponse, PlanningPhase, SavedTrip, TripProposal } from "@gosmart/shared";
import { confirmProposal, isConversationConflict, rejectProposal, sendChatMessage, type ChatLocationPayload } from "../../api/ai";
import { ApiError } from "../../api/auth";
import { createConversation, getEarlierMessages } from "../../api/conversations";
import { requestBrowserLocation, type BrowserLocationResult } from "../map/geolocation";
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

const GPS_MAX_AGE_MS = 5 * 60_000;

function usesGpsOrigin(tripIntent: unknown): boolean {
  if (typeof tripIntent !== "object" || tripIntent === null || !("origin" in tripIntent)) return false;
  const { origin } = tripIntent;
  return typeof origin === "object" && origin !== null && "selection" in origin && origin.selection === "gps";
}

async function locationAlreadyAllowed(): Promise<boolean> {
  try {
    const permission = await navigator.permissions?.query({ name: "geolocation" });
    return permission?.state === "granted";
  } catch {
    return false;
  }
}

interface ChatMessage {
  options?: ClarificationOption[];
  id: string;
  position?: number;
  role: "user" | "assistant";
  text: string;
}

function proposalKey(proposal: TripProposal) {
  return `${proposal.proposalId}:${proposal.revision}`;
}

function toChatMessage(record: ConversationMessageRecord, options: ClarificationOption[] = []): ChatMessage {
  return { id: record.messageId, position: record.position, role: record.role, text: record.content, options };
}

function restoreMessages(records: ConversationMessageRecord[]): ChatMessage[] {
  const latest = [...records].reverse().find(record => record.role === "assistant");
  return records.map(record => toChatMessage(record, record === latest ? record.options : []));
}

function mergeTurn(current: ChatMessage[], pendingId: string, written: ConversationMessageRecord[], response: ConversationTurnResponse): ChatMessage[] {
  if (!written.length) {
    return [...current, { id: `${pendingId}-reply`, role: "assistant", text: response.message, options: response.options ?? [] }];
  }
  const positions = new Set(written.map(record => record.position));
  const kept = current
    .filter(item => item.id !== pendingId && (item.position === undefined || !positions.has(item.position)))
    .map(item => item.options?.length ? { ...item, options: [] } : item);
  const added = [...written].sort((a, b) => a.position - b.position).map(record => toChatMessage(record));
  const latest = [...added].reverse().find(item => item.role === "assistant");
  if (latest) {
    const record = written.find(item => item.messageId === latest.id);
    latest.options = record?.options.length ? record.options : response.options ?? [];
  }
  return [...kept, ...added];
}

export interface ConversationSessionProps {
  detail: ConversationDetail | null;
  initialNotice?: string;
  gpsRef: RefObject<ChatLocationPayload | null>;
  dismissalRef?: RefObject<(() => void) | null>;
  untouchedRef: RefObject<(() => boolean) | null>;
  mapDeferred: boolean;
  visible?: boolean;
  isActive: () => boolean;
  onCreated: (conversation: ConversationSummary) => void;
  onTurn: (conversation: ConversationSummary) => void;
  onConflict: (conversationId: string) => void;
  trackMutation: (conversationId: string, mutation: Promise<unknown>) => void;
  onRestore: (proposal: TripProposal | null, trip: SavedTrip | null) => void;
  onProposalChange: (proposal: TripProposal | null) => void;
  onTripConfirmed: (trip: SavedTrip) => void;
  onDirections?: (query: string) => void;
}

export function ConversationSession({
  detail, initialNotice, gpsRef, dismissalRef, untouchedRef, mapDeferred, visible = true, isActive,
  onCreated, onTurn, onConflict, trackMutation, onRestore, onProposalChange, onTripConfirmed, onDirections,
}: ConversationSessionProps) {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>(() => restoreMessages(detail?.messages ?? []));
  const [hasEarlier, setHasEarlier] = useState(detail?.hasEarlierMessages ?? false);
  const [isLoadingEarlier, setIsLoadingEarlier] = useState(false);
  const [progress, setProgress] = useState<PlanningPhase | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(initialNotice ?? null);
  const [proposal, setProposal] = useState<TripProposal | null>(detail?.proposal ?? null);
  const [proposalExpired, setProposalExpired] = useState(detail?.proposalExpired ?? false);
  const [confirmedTrip, setConfirmedTrip] = useState<SavedTrip | null>(detail?.confirmedTrip ?? null);
  const [proposalStatus, setProposalStatus] = useState<"idle" | "working">("idle");
  const [destinationQuery, setDestinationQuery] = useState(detail?.destinationQuery ?? "");
  const transcript = useRef<HTMLDivElement>(null);
  const prependAnchor = useRef<number | null>(null);
  const conversationId = useRef<string | null>(detail?.conversation.conversationId ?? null);
  const revision = useRef(detail?.revision ?? 0);
  const gpsOrigin = useRef(usesGpsOrigin(detail?.tripIntent));
  const creating = useRef<Promise<string> | null>(null);
  const proposalRef = useRef<TripProposal | null>(detail?.proposal ?? null);
  const confirming = useRef(false);
  const active = useRef<AbortController | null>(null);
  const pendingTurn = useRef<{ id: string; retry: string | null; committed: ConversationTurnResponse | null } | null>(null);
  const nextPendingId = useRef(0);
  const settledProposals = useRef(new Map<string, "discarded" | "confirmed">());
  const pendingRejection = useRef<Promise<void> | null>(null);
  const earlierRequest = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const callbacks = useRef({ isActive, onCreated, onTurn, onConflict, trackMutation, onRestore, onProposalChange, onTripConfirmed });
  const untouched = messages.length === 0 && !isLoading && !proposal && !confirmedTrip && !proposalExpired &&
    (detail === null || (detail.status === "idle" && detail.messages.length === 0));

  useLayoutEffect(() => {
    callbacks.current = { isActive, onCreated, onTurn, onConflict, trackMutation, onRestore, onProposalChange, onTripConfirmed };
    untouchedRef.current = () => untouched && !active.current && !creating.current;
  });

  const alive = () => mounted.current && callbacks.current.isActive();

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
      active.current = null;
      earlierRequest.current?.abort();
      earlierRequest.current = null;
    };
  }, []);

  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !detail) return;
    restored.current = true;
    if (detail.proposal || detail.confirmedTrip) callbacks.current.onRestore(detail.proposal, detail.confirmedTrip);
  }, [detail]);

  useLayoutEffect(() => {
    const panel = transcript.current;
    if (!panel || prependAnchor.current === null) return;
    panel.scrollTop += panel.scrollHeight - prependAnchor.current;
  }, [messages]);

  useEffect(() => {
    const panel = transcript.current;
    if (!panel || !visible) return;
    if (prependAnchor.current !== null) {
      prependAnchor.current = null;
      return;
    }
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
  }, [messages, progress, isLoading, proposal, visible]);

  function showProposal(next: TripProposal | null) {
    proposalRef.current = next;
    setProposal(next);
  }

  function clearOptions() {
    setMessages(current => current.map(item => item.options?.length ? { ...item, options: [] } : item));
  }

  function releaseProposal(target: TripProposal) {
    const id = conversationId.current;
    const key = proposalKey(target);
    if (!id || settledProposals.current.get(key) === "confirmed") return;
    settledProposals.current.set(key, "discarded");
    const request = (pendingRejection.current ?? Promise.resolve())
      .then(() => rejectProposal(id, target))
      .then(({ conversationRevision }) => {
        revision.current = Math.max(revision.current, conversationRevision);
      })
      .catch((requestError: unknown) => {
        if (isConversationConflict(requestError) && alive()) callbacks.current.onConflict(id);
      })
      .finally(() => {
        if (pendingRejection.current === request) pendingRejection.current = null;
      });
    pendingRejection.current = request;
    callbacks.current.trackMutation(id, request);
  }

  function discardProposal() {
    const current = proposalRef.current;
    if (!current) return;
    releaseProposal(current);
    showProposal(null);
    clearOptions();
    callbacks.current.onProposalChange(null);
  }

  function commitTurn(response: ConversationTurnResponse) {
    revision.current = response.revision;
    gpsOrigin.current = usesGpsOrigin(response.tripIntent);
    callbacks.current.onTurn(response.conversation);
  }

  function applyTurn(response: ConversationTurnResponse, pendingId: string) {
    setMessages(current => mergeTurn(current, pendingId, response.messages, response));
    setDestinationQuery(response.destinationQuery ?? "");
    setProposalExpired(false);
    setConfirmedTrip(null);
    applyResponseProposal(response);
  }

  function stopPlanning() {
    const controller = active.current;
    if (!controller) return false;
    active.current = null;
    controller.abort();
    const turn = pendingTurn.current;
    pendingTurn.current = null;
    if (turn?.committed) applyTurn(turn.committed, turn.id);
    else if (turn) setMessages(current => current.filter(item => item.id !== turn.id));
    setIsLoading(false);
    setProgress(null);
    return true;
  }

  function handleCancel() {
    const turn = pendingTurn.current;
    if (!stopPlanning()) return;
    if (turn?.retry && !turn.committed) setInput(turn.retry);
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

  function ensureConversation(): Promise<string> {
    if (conversationId.current) return Promise.resolve(conversationId.current);
    creating.current ??= createConversation()
      .then((created) => {
        const id = created.conversation.conversationId;
        conversationId.current = id;
        revision.current = created.revision;
        callbacks.current.onCreated(created.conversation);
        return id;
      })
      .finally(() => { creating.current = null; });
    return creating.current;
  }

  function freshGps() {
    const gps = gpsRef.current;
    if (!gps) return null;
    const age = Date.now() - Date.parse(gps.capturedAt);
    return Number.isFinite(age) && age <= GPS_MAX_AGE_MS ? gps : null;
  }

  function rememberLocation(location: Extract<BrowserLocationResult, { status: "granted" }>): ChatLocationPayload {
    const payload: ChatLocationPayload = {
      id: `gps:${location.position.latitude},${location.position.longitude}`,
      label: "Current location",
      latitude: location.position.latitude,
      longitude: location.position.longitude,
      resultType: "gps",
      capturedAt: location.capturedAt,
      ...(location.position.accuracyMeters === undefined ? {} : { accuracyMeters: location.position.accuracyMeters }),
    };
    gpsRef.current = payload;
    return payload;
  }

  /** Refresh a GPS origin before resuming, but only when permission was already given. */
  async function turnLocation(signal: AbortSignal): Promise<ChatLocationPayload | null> {
    const current = freshGps();
    if (current || !gpsOrigin.current) return current;
    if (!gpsRef.current && !await locationAlreadyAllowed()) return null;
    signal.throwIfAborted();
    const location = await requestBrowserLocation();
    signal.throwIfAborted();
    if (location.status !== "granted") {
      gpsRef.current = null;
      return null;
    }
    rememberLocation(location);
    return freshGps();
  }

  async function resolveLocationIfNeeded(id: string, message: string, response: ConversationTurnResponse, signal: AbortSignal) {
    if (!response.locationRequest) return response;
    const location = await requestBrowserLocation();
    signal.throwIfAborted();
    const onProgress = (phase: PlanningPhase) => { if (!signal.aborted) setProgress(phase); };
    if (location.status !== "granted") {
      gpsRef.current = null;
      return sendChatMessage(id, message, null, {
        expectedRevision: revision.current, signal, onProgress, continuePlanning: true,
        locationStatus: location.status,
      });
    }
    const payload = rememberLocation(location);
    return sendChatMessage(id, message, payload, {
      expectedRevision: revision.current, signal, onProgress, continuePlanning: true,
      locationStatus: "granted",
    });
  }

  function applyResponseProposal(response: ConversationTurnResponse) {
    const next = response.proposal;
    if (!next) {
      if (proposalRef.current) {
        settledProposals.current.set(proposalKey(proposalRef.current), "discarded");
        showProposal(null);
        callbacks.current.onProposalChange(null);
      }
      return;
    }
    const settled = settledProposals.current.get(proposalKey(next));
    if (settled) {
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

  async function submit(message: string, optionId?: string, keepDraft = Boolean(optionId)) {
    if (!message || active.current || confirming.current) return;
    setProgress(null);

    const pendingId = `pending-${nextPendingId.current++}`;
    setMessages((current) => [...current, { id: pendingId, role: "user", text: message }]);
    const controller = new AbortController();
    active.current = controller;
    const turn = { id: pendingId, retry: keepDraft ? null : message, committed: null as ConversationTurnResponse | null };
    pendingTurn.current = turn;
    const isCurrent = () => active.current === controller && !controller.signal.aborted && alive();
    setDestinationQuery("");
    if (!keepDraft) setInput("");
    setError(null);
    setNotice(null);
    setIsLoading(true);

    try {
      if (pendingRejection.current) {
        await pendingRejection.current;
        if (!isCurrent()) return;
      }
      const id = conversationId.current ?? await ensureConversation();
      if (!isCurrent()) return;
      const location = await turnLocation(controller.signal);
      if (!isCurrent()) return;
      const initial = await sendChatMessage(id, message, location, {
        expectedRevision: revision.current,
        signal: controller.signal,
        onProgress: (phase) => { if (isCurrent()) setProgress(phase); },
        ...(optionId ? { optionId } : {}),
      });
      if (!isCurrent()) return;
      commitTurn(initial);
      turn.committed = initial;
      let response = initial;
      if (initial.locationRequest) {
        const continued = await resolveLocationIfNeeded(id, message, initial, controller.signal);
        if (!isCurrent()) return;
        commitTurn(continued);
        const replaced = new Set(continued.messages.map(record => record.position));
        response = {
          ...continued,
          messages: [...initial.messages.filter(record => !replaced.has(record.position)), ...continued.messages],
        };
      }
      pendingTurn.current = null;
      if (!keepDraft && response.destinationQuery && !response.clarificationQuestion) setInput(message);
      applyTurn(response, pendingId);
    } catch (requestError) {
      if (!isCurrent()) return;
      pendingTurn.current = null;
      if (isConversationConflict(requestError) && conversationId.current) {
        active.current = null;
        callbacks.current.onConflict(conversationId.current);
        return;
      }
      if (turn.committed) {
        applyTurn(turn.committed, pendingId);
      } else {
        setMessages(current => current.filter(item => item.id !== pendingId));
        if (!keepDraft) setInput(message);
      }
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

  async function loadEarlier() {
    const id = conversationId.current;
    const before = messages.find(item => item.position !== undefined)?.position;
    if (!id || before === undefined || earlierRequest.current) return;
    const controller = new AbortController();
    earlierRequest.current = controller;
    setIsLoadingEarlier(true);
    setError(null);
    try {
      const page = await getEarlierMessages(id, before, controller.signal);
      if (controller.signal.aborted || !alive()) return;
      prependAnchor.current = transcript.current?.scrollHeight ?? null;
      setMessages(current => {
        const known = new Set(current.map(item => item.position));
        return [...page.messages.filter(record => !known.has(record.position)).map(record => toChatMessage(record)), ...current];
      });
      setHasEarlier(page.hasEarlierMessages && page.messages.length > 0);
    } catch (requestError) {
      if (controller.signal.aborted || !alive()) return;
      setError(requestError instanceof Error ? requestError.message : "Earlier messages could not be loaded.");
    } finally {
      if (earlierRequest.current === controller) {
        earlierRequest.current = null;
        if (alive()) setIsLoadingEarlier(false);
      }
    }
  }

  async function handleConfirm(acknowledgeUnknownConstraints = false) {
    const target = proposalRef.current;
    const id = conversationId.current;
    if (!target || !id || confirming.current || active.current) return;
    if (target.feasibility === "infeasible" || (target.canConfirm === false && !acknowledgeUnknownConstraints)) return;
    confirming.current = true;
    setProposalStatus("working"); setError(null);
    const request = confirmProposal(id, target, acknowledgeUnknownConstraints);
    callbacks.current.trackMutation(id, request);
    try {
      const { trip, conversationRevision } = await request;
      revision.current = Math.max(revision.current, conversationRevision);
      settledProposals.current.set(proposalKey(target), "confirmed");
      if (!alive() || proposalRef.current !== target) return;
      callbacks.current.onTripConfirmed(trip);
      setConfirmedTrip(trip);
      showProposal(null);
      clearOptions();
      setNotice("Trip confirmed and saved.");
    }
    catch (requestError) {
      if (!alive() || proposalRef.current !== target) return;
      if (isConversationConflict(requestError)) {
        callbacks.current.onConflict(id);
        return;
      }
      if (requestError instanceof ApiError && (requestError.status === 404 || requestError.message === "Proposal is stale or expired")) {
        discardProposal();
      }
      setError(requestError instanceof Error ? requestError.message : "Trip confirmation failed.");
    }
    finally {
      confirming.current = false;
      if (alive()) setProposalStatus("idle");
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
    <>
      <div ref={transcript} aria-live="polite" className="relative min-h-0 flex-1 overflow-y-auto bg-slate-50/60 px-3 py-3 sm:px-4 sm:py-4">
        {hasEarlier ? (
          <div className="mb-3 flex justify-center">
            <button type="button" disabled={isLoadingEarlier} onClick={() => void loadEarlier()} className="btn btn-secondary py-1.5 text-[13px]">
              {isLoadingEarlier ? <span aria-hidden="true" className="spinner text-blue-600" /> : null}
              Load earlier messages
            </button>
          </div>
        ) : null}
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
        {proposalExpired && !proposal ? (
          <div role="group" aria-label="Expired route" className="card mt-4 p-3">
            <p className="text-sm text-slate-700">Your previous route has expired. Refresh it to see an up-to-date plan.</p>
            <button type="button" disabled={busy} onClick={() => void submit("Please recalculate my route.", undefined, true)} className="btn btn-primary mt-2.5 py-1.5 text-[13px]">
              Refresh route
            </button>
          </div>
        ) : null}
        {confirmedTrip && !proposal ? (
          <p className="mt-3 rounded-lg border border-emerald-100 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-800">
            Saved trip for this conversation: {confirmedTrip.stops[0]?.name ?? "Origin"} → {confirmedTrip.stops.at(-1)?.name ?? "Destination"}
          </p>
        ) : null}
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
        {mapDeferred ? <p role="status" className="mb-2.5 rounded-lg bg-blue-50 px-3 py-2 text-[13px] text-blue-800">The map will update after navigation ends.</p> : null}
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
    </>
  );
}
