import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConversationDetail, ConversationSummary, LocationResult, SavedTrip, TripProposal } from "@gosmart/shared";
import type { ChatLocationPayload } from "../../api/ai";
import { ApiError } from "../../api/auth";
import { createConversation, deleteConversation, getConversation, listConversations, renameConversation } from "../../api/conversations";
import { ConversationBar, type ConversationListStatus } from "./ConversationBar";
import { ConversationSession } from "./ConversationSession";

const CONFLICT_NOTICE = "This conversation was updated elsewhere. The latest version is now shown.";

type Session =
  | { kind: "loading"; key: number }
  | { kind: "error"; key: number; conversationId: string | null; notice?: string }
  | { kind: "ready"; key: number; detail: ConversationDetail | null; notice?: string };

function storageKey(userId: string) {
  return `gosmart.activeConversation.${userId}`;
}

function readRemembered(userId: string | undefined) {
  if (!userId) return null;
  try { return window.localStorage.getItem(storageKey(userId)); } catch { return null; }
}

function remember(userId: string | undefined, conversationId: string | null) {
  if (!userId) return;
  try {
    if (conversationId) window.localStorage.setItem(storageKey(userId), conversationId);
    else window.localStorage.removeItem(storageKey(userId));
  } catch { /* Storage is optional. */ }
}

function newestFirst(conversations: ConversationSummary[]) {
  return [...conversations].sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
}

export function AiChatPanel({
  userId, currentLocation = null, mapDeferred = false, visible = true,
  onProposalChange = () => undefined, onTripConfirmed = () => undefined,
  onConversationRestore, onConversationLeave, onDirections, dismissalRef,
}: {
  userId?: string;
  onDirections?: (query: string) => void;
  currentLocation?: (LocationResult & { capturedAt?: string }) | null;
  mapDeferred?: boolean;
  visible?: boolean;
  onProposalChange?: (proposal: TripProposal | null) => void;
  onTripConfirmed?: (trip: SavedTrip) => void;
  onConversationRestore?: (proposal: TripProposal | null, trip: SavedTrip | null) => void;
  onConversationLeave?: () => void;
  dismissalRef?: RefObject<(() => void) | null>;
} = {}) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listStatus, setListStatus] = useState<ConversationListStatus>("loading");
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [session, setSession] = useState<Session>({ kind: "loading", key: 0 });

  const listRef = useRef<ConversationSummary[]>([]);
  const cursorRef = useRef<string | null>(null);
  const activeRef = useRef<string | null>(null);
  const generation = useRef(0);
  const loadRequest = useRef<AbortController | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const creatingRef = useRef(false);
  const mutations = useRef(new Map<string, Promise<unknown>>());
  const renamed = useRef(new Set<string>());
  const deleted = useRef(new Set<string>());
  const untouchedRef = useRef<(() => boolean) | null>(null);
  const gpsRef = useRef<ChatLocationPayload | null>(null);
  const mapCallbacks = useRef({ onProposalChange, onTripConfirmed, onConversationRestore, onConversationLeave });

  useLayoutEffect(() => {
    mapCallbacks.current = { onProposalChange, onTripConfirmed, onConversationRestore, onConversationLeave };
  });

  useEffect(() => {
    if (currentLocation?.resultType !== "gps") return;
    const previous = gpsRef.current;
    const capturedAt = currentLocation.capturedAt ??
      (previous?.id === currentLocation.id ? previous.capturedAt : new Date().toISOString());
    if (previous && Date.parse(previous.capturedAt) > Date.parse(capturedAt)) return;
    gpsRef.current = {
      id: currentLocation.id,
      label: currentLocation.label,
      latitude: currentLocation.latitude,
      longitude: currentLocation.longitude,
      resultType: currentLocation.resultType,
      capturedAt,
    };
  }, [currentLocation]);

  function updateList(next: ConversationSummary[]) {
    const remaining = next.filter(item => !deleted.current.has(item.conversationId));
    listRef.current = remaining;
    setConversations(remaining);
  }

  function updateCursor(cursor: string | null) {
    cursorRef.current = cursor;
    setNextCursor(cursor);
  }

  function moveToTop(summary: ConversationSummary) {
    updateList([summary, ...listRef.current.filter(item => item.conversationId !== summary.conversationId)]);
  }

  function replaceEntry(summary: ConversationSummary) {
    updateList(listRef.current.some(item => item.conversationId === summary.conversationId)
      ? listRef.current.map(item => item.conversationId === summary.conversationId ? summary : item)
      : newestFirst([...listRef.current, summary]));
  }

  function selectActive(conversationId: string | null) {
    activeRef.current = conversationId;
    setActiveId(conversationId);
    remember(userId, conversationId);
  }

  function beginSession() {
    loadRequest.current?.abort();
    loadRequest.current = null;
    generation.current += 1;
    untouchedRef.current = null;
    const { onConversationLeave: leave, onProposalChange: change } = mapCallbacks.current;
    if (leave) leave();
    else change(null);
    setActionError(null);
    return generation.current;
  }

  const isCurrent = (key: number) => mounted.current && generation.current === key;

  function showReady(key: number, detail: ConversationDetail | null, notice?: string) {
    selectActive(detail?.conversation.conversationId ?? null);
    if (detail) replaceEntry(detail.conversation);
    setSession({ kind: "ready", key, detail, ...(notice ? { notice } : {}) });
  }

  async function fetchDetail(conversationId: string, signal: AbortSignal) {
    const pending = mutations.current.get(conversationId);
    if (pending) await pending.catch(() => undefined);
    signal.throwIfAborted();
    return getConversation(conversationId, signal);
  }

  async function openConversation(conversationId: string, notice?: string) {
    const key = beginSession();
    const controller = new AbortController();
    loadRequest.current = controller;
    activeRef.current = conversationId;
    setActiveId(conversationId);
    setSession({ kind: "loading", key });
    try {
      const detail = await fetchDetail(conversationId, controller.signal);
      if (isCurrent(key)) showReady(key, detail, notice);
    } catch {
      if (isCurrent(key)) setSession({ kind: "error", key, conversationId, ...(notice ? { notice } : {}) });
    }
  }

  function openFresh() {
    showReady(beginSession(), null);
  }

  async function restoreInitial() {
    const key = beginSession();
    const controller = new AbortController();
    loadRequest.current = controller;
    setSession({ kind: "loading", key });
    setListStatus("loading");
    let page;
    try {
      page = await listConversations(null, controller.signal);
    } catch {
      if (isCurrent(key)) {
        setListStatus("error");
        setSession({ kind: "error", key, conversationId: null });
      }
      return;
    }
    if (!isCurrent(key)) return;
    const ordered = newestFirst(page.conversations);
    updateList(ordered);
    updateCursor(page.nextCursor);
    setListStatus("ready");

    const remembered = readRemembered(userId);
    const latest = ordered[0]?.conversationId ?? null;
    const rememberedListed = remembered !== null && ordered.some(item => item.conversationId === remembered);
    let target = remembered && (rememberedListed || page.nextCursor) ? remembered : latest;
    if (!target) {
      showReady(key, null);
      return;
    }
    activeRef.current = target;
    setActiveId(target);
    try {
      let detail: ConversationDetail;
      try {
        detail = await fetchDetail(target, controller.signal);
      } catch (requestError) {
        const missing = requestError instanceof ApiError && (requestError.status === 404 || requestError.status === 400);
        if (target === latest || !missing) throw requestError;
        if (!isCurrent(key)) return;
        if (!latest) {
          showReady(key, null);
          return;
        }
        target = latest;
        activeRef.current = target;
        setActiveId(target);
        detail = await fetchDetail(target, controller.signal);
      }
      if (isCurrent(key)) showReady(key, detail);
    } catch {
      if (isCurrent(key)) setSession({ kind: "error", key, conversationId: target });
    }
  }

  useEffect(() => {
    mounted.current = true;
    void restoreInitial();
    return () => {
      mounted.current = false;
      generation.current += 1;
      loadRequest.current?.abort();
      listRequest.current?.abort();
    };
    // The dashboard keys this panel by user, so restoration runs once per mount.
  }, []);

  async function reloadList() {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setListStatus("loading");
    setIsLoadingMore(false);
    try {
      const page = await listConversations(null, controller.signal);
      if (controller.signal.aborted || !mounted.current) return;
      const fetched = new Set(page.conversations.map(item => item.conversationId));
      updateList(newestFirst([...page.conversations, ...listRef.current.filter(item => !fetched.has(item.conversationId))]));
      updateCursor(page.nextCursor);
      setListStatus("ready");
    } catch {
      if (!controller.signal.aborted && mounted.current) setListStatus("error");
    }
  }

  async function loadMore() {
    const cursor = cursorRef.current;
    if (!cursor || isLoadingMore) return;
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setIsLoadingMore(true);
    setActionError(null);
    try {
      const page = await listConversations(cursor, controller.signal);
      if (controller.signal.aborted || !mounted.current) return;
      const known = new Set(listRef.current.map(item => item.conversationId));
      updateList([...listRef.current, ...newestFirst(page.conversations.filter(item => !known.has(item.conversationId)))]);
      updateCursor(page.nextCursor);
    } catch {
      if (!controller.signal.aborted && mounted.current) setActionError("More conversations could not be loaded. Please try again.");
    } finally {
      if (listRequest.current === controller && mounted.current) setIsLoadingMore(false);
    }
  }

  async function handleNewChat() {
    if (creatingRef.current) return;
    const id = activeRef.current;
    if (session.kind === "ready" && untouchedRef.current?.() && !(id && renamed.current.has(id))) return;
    const key = generation.current;
    creatingRef.current = true;
    setIsCreating(true);
    setActionError(null);
    try {
      const detail = await createConversation();
      if (!mounted.current) return;
      moveToTop(detail.conversation);
      if (isCurrent(key)) showReady(beginSession(), detail);
    } catch {
      if (isCurrent(key)) setActionError("A new chat could not be created. Please try again.");
    } finally {
      creatingRef.current = false;
      if (mounted.current) setIsCreating(false);
    }
  }

  function handleSelect(conversationId: string) {
    if (conversationId === activeRef.current && session.kind !== "error") return;
    void openConversation(conversationId);
  }

  async function handleRename(conversationId: string, title: string) {
    setActionError(null);
    try {
      const summary = await renameConversation(conversationId, title);
      if (!mounted.current) return false;
      renamed.current.add(conversationId);
      if (listRef.current.some(item => item.conversationId === conversationId)) replaceEntry(summary);
      return true;
    } catch (requestError) {
      if (mounted.current) setActionError(requestError instanceof ApiError ? requestError.message : "The conversation could not be renamed. Please try again.");
      return false;
    }
  }

  async function handleDelete(conversationId: string) {
    setActionError(null);
    try {
      await deleteConversation(conversationId);
    } catch (requestError) {
      if (!(requestError instanceof ApiError && requestError.status === 404)) {
        if (mounted.current) setActionError("The conversation could not be deleted. Please try again.");
        return false;
      }
    }
    if (!mounted.current) return false;
    deleted.current.add(conversationId);
    updateList(listRef.current);
    if (activeRef.current !== conversationId) return true;

    const next = listRef.current[0];
    if (next) void openConversation(next.conversationId);
    else if (cursorRef.current) {
      selectActive(null);
      void restoreInitial();
    } else openFresh();
    return true;
  }

  function trackMutation(conversationId: string, mutation: Promise<unknown>) {
    const previous = mutations.current.get(conversationId) ?? Promise.resolve();
    const settled = Promise.allSettled([previous, mutation]).finally(() => {
      if (mutations.current.get(conversationId) === settled) mutations.current.delete(conversationId);
    });
    mutations.current.set(conversationId, settled);
  }

  const key = session.key;
  const activeSummary = conversations.find(item => item.conversationId === activeId) ??
    (session.kind === "ready" ? session.detail?.conversation : undefined);
  const title = activeSummary?.title ?? (activeId ? "Conversation" : "New chat");

  return (
    <section aria-label="AI Chat" className="flex h-full min-h-0 flex-col bg-white">
      <ConversationBar
        title={title}
        conversations={conversations}
        activeId={activeId}
        listStatus={listStatus}
        hasMore={nextCursor !== null}
        isLoadingMore={isLoadingMore}
        isCreating={isCreating}
        canCreate={session.kind !== "loading" || activeId !== null}
        actionError={actionError}
        onNewChat={() => void handleNewChat()}
        onSelect={handleSelect}
        onRename={handleRename}
        onDelete={handleDelete}
        onLoadMore={() => void loadMore()}
        onRetryList={() => void (session.kind === "error" && session.conversationId === null ? restoreInitial() : reloadList())}
      >
        {session.kind === "loading" ? (
          <p role="status" className="flex flex-1 items-center justify-center gap-2 bg-slate-50/60 text-sm text-slate-500">
            <span aria-hidden="true" className="spinner text-blue-600" />
            Loading conversation…
          </p>
        ) : null}
        {session.kind === "error" ? (
          <div className="flex flex-1 items-center justify-center bg-slate-50/60 p-4">
            <div role="alert" className="alert-error max-w-xs text-center">
              <p>Your conversation could not be loaded.</p>
              <button
                type="button"
                className="btn btn-secondary mt-3 py-1.5"
                onClick={() => void (session.conversationId ? openConversation(session.conversationId, session.notice) : restoreInitial())}
              >
                Retry
              </button>
            </div>
          </div>
        ) : null}
        {session.kind === "ready" ? (
          <ConversationSession
            key={key}
            detail={session.detail}
            {...(session.notice ? { initialNotice: session.notice } : {})}
            gpsRef={gpsRef}
            {...(dismissalRef ? { dismissalRef } : {})}
            untouchedRef={untouchedRef}
            mapDeferred={mapDeferred}
            visible={visible}
            isActive={() => isCurrent(key)}
            onCreated={(summary) => {
              if (!mounted.current) return;
              moveToTop(summary);
              if (isCurrent(key)) selectActive(summary.conversationId);
            }}
            onTurn={(summary) => {
              if (isCurrent(key)) moveToTop(summary);
            }}
            onConflict={(conversationId) => {
              if (isCurrent(key)) void openConversation(conversationId, CONFLICT_NOTICE);
            }}
            trackMutation={trackMutation}
            onRestore={(proposal, trip) => {
              if (!isCurrent(key)) return;
              const restore = mapCallbacks.current.onConversationRestore;
              if (restore) restore(proposal, trip);
              else if (proposal) mapCallbacks.current.onProposalChange(proposal);
            }}
            onProposalChange={(proposal) => {
              if (isCurrent(key)) mapCallbacks.current.onProposalChange(proposal);
            }}
            onTripConfirmed={(trip) => {
              if (isCurrent(key)) mapCallbacks.current.onTripConfirmed(trip);
            }}
            {...(onDirections ? { onDirections } : {})}
          />
        ) : null}
      </ConversationBar>
    </section>
  );
}
