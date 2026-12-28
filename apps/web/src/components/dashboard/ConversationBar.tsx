import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { CONVERSATION_TITLE_MAX_LENGTH, type ConversationSummary } from "@gosmart/shared";

export type ConversationListStatus = "loading" | "ready" | "error";

interface ConversationBarProps {
  title: string;
  conversations: ConversationSummary[];
  activeId: string | null;
  listStatus: ConversationListStatus;
  hasMore: boolean;
  isLoadingMore: boolean;
  isCreating: boolean;
  canCreate: boolean;
  actionError: string | null;
  onNewChat: () => void;
  onSelect: (conversationId: string) => void;
  onRename: (conversationId: string, title: string) => Promise<boolean>;
  onDelete: (conversationId: string) => Promise<boolean>;
  onLoadMore: () => void;
  onRetryList: () => void;
  children: ReactNode;
}

function formatActivity(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

const iconButton = "grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600";

export function ConversationBar({
  title, conversations, activeId, listStatus, hasMore, isLoadingMore, isCreating, canCreate, actionError,
  onNewChat, onSelect, onRename, onDelete, onLoadMore, onRetryList, children,
}: ConversationBarProps) {
  const [open, setOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function close() {
    setOpen(false);
    setRenamingId(null);
    setConfirmingId(null);
  }

  async function saveRename(event: FormEvent<HTMLFormElement>, conversationId: string) {
    event.preventDefault();
    const next = draft.trim();
    if (!next || workingId) return;
    setWorkingId(conversationId);
    const saved = await onRename(conversationId, next);
    if (!mounted.current) return;
    setWorkingId(null);
    if (saved) setRenamingId(current => current === conversationId ? null : current);
  }

  async function confirmDelete(conversationId: string) {
    if (workingId) return;
    setWorkingId(conversationId);
    const deleted = await onDelete(conversationId);
    if (!mounted.current) return;
    setWorkingId(null);
    if (deleted) setConfirmingId(current => current === conversationId ? null : current);
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-white"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          close();
          toggle.current?.focus();
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-2.5 py-1.5 sm:px-4 sm:py-2">
        <button
          ref={toggle}
          type="button"
          aria-label={`Conversations: ${title}`}
          aria-expanded={open}
          aria-controls="conversation-list"
          onClick={() => (open ? close() : setOpen(true))}
          className="btn btn-ghost min-w-0 flex-1 justify-start px-2 py-1.5 text-slate-900"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-slate-500" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 6h16M4 12h16M4 18h10" />
          </svg>
          <span className="min-w-0 truncate">{title}</span>
          <svg aria-hidden="true" viewBox="0 0 24 24" className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
        <button
          type="button"
          disabled={!canCreate || isCreating}
          onClick={() => { close(); onNewChat(); }}
          className="btn btn-secondary shrink-0 gap-1.5 px-2.5 py-1.5 text-[13px]"
        >
          {isCreating ? <span aria-hidden="true" className="spinner text-blue-600" /> : (
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          )}
          New chat
        </button>
      </div>

      {actionError ? <p role="alert" className="alert-error mx-2.5 my-2 shrink-0 sm:mx-4">{actionError}</p> : null}

      {open ? (
        <section id="conversation-list" aria-label="Conversations" className="min-h-0 flex-1 overflow-y-auto bg-slate-50/60 p-2.5 sm:p-4">
          {listStatus === "loading" ? (
            <p role="status" className="flex items-center gap-2 text-sm text-slate-500">
              <span aria-hidden="true" className="spinner text-blue-600" />
              Loading conversations…
            </p>
          ) : null}
          {listStatus === "error" ? (
            <div role="alert" className="alert-error">
              <p>Conversations could not be loaded.</p>
              <button type="button" onClick={onRetryList} className="btn btn-secondary mt-2 py-1.5">Retry loading conversations</button>
            </div>
          ) : null}
          {listStatus === "ready" && !conversations.length ? (
            <p className="py-8 text-center text-sm text-slate-500">No previous conversations yet.</p>
          ) : null}
          <ul className="space-y-2">
            {conversations.map((conversation) => {
              const id = conversation.conversationId;
              const isActive = id === activeId;
              const working = workingId === id;
              return (
                <li key={id} className={`card p-2 ${isActive ? "border-blue-300 bg-blue-50/60" : ""}`}>
                  {renamingId === id ? (
                    <form onSubmit={(event) => void saveRename(event, id)} className="space-y-2 p-1">
                      <input
                        aria-label="Conversation title"
                        autoFocus
                        value={draft}
                        maxLength={CONVERSATION_TITLE_MAX_LENGTH}
                        disabled={working}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.stopPropagation();
                            setRenamingId(null);
                          }
                        }}
                        className="field px-2.5 py-1.5"
                      />
                      <div className="flex gap-2">
                        <button type="submit" disabled={working || !draft.trim()} className="btn btn-primary py-1.5 text-[13px]">Save title</button>
                        <button type="button" disabled={working} onClick={() => setRenamingId(null)} className="btn btn-secondary py-1.5 text-[13px]">Cancel rename</button>
                      </div>
                    </form>
                  ) : (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-current={isActive ? "true" : undefined}
                        onClick={() => { close(); onSelect(id); toggle.current?.focus(); }}
                        className="min-w-0 flex-1 rounded-lg px-2 py-1.5 text-left hover:bg-slate-100/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                      >
                        <span className={`block truncate text-sm font-medium ${isActive ? "text-blue-700" : "text-slate-900"}`}>{conversation.title}</span>
                        <span className="block text-xs text-slate-500">{formatActivity(conversation.updatedAt)}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Rename ${conversation.title}`}
                        title="Rename"
                        disabled={workingId !== null}
                        onClick={() => { setConfirmingId(null); setDraft(conversation.title); setRenamingId(id); }}
                        className={iconButton}
                      >
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${conversation.title}`}
                        title="Delete"
                        disabled={workingId !== null}
                        onClick={() => { setRenamingId(null); setConfirmingId(id); }}
                        className={`${iconButton} hover:bg-red-50 hover:text-red-600`}
                      >
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
                        </svg>
                      </button>
                    </div>
                  )}
                  {confirmingId === id ? (
                    <div role="group" aria-label="Confirm conversation deletion" className="mt-2 rounded-lg border border-red-200 bg-red-50 p-3">
                      <p className="text-sm text-red-800">Delete this conversation? Saved trips from it are kept.</p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <button type="button" disabled={working} onClick={() => void confirmDelete(id)} className="btn bg-red-600 py-1.5 text-[13px] text-white hover:bg-red-700 disabled:bg-slate-300">
                          {working ? "Deleting…" : "Confirm delete"}
                        </button>
                        <button type="button" disabled={working} onClick={() => setConfirmingId(null)} className="btn btn-secondary py-1.5 text-[13px]">Keep conversation</button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {hasMore && listStatus === "ready" ? (
            <button type="button" disabled={isLoadingMore} onClick={onLoadMore} className="btn btn-secondary mt-3 w-full py-1.5 text-[13px]">
              {isLoadingMore ? <span aria-hidden="true" className="spinner text-blue-600" /> : null}
              Load more conversations
            </button>
          ) : null}
        </section>
      ) : null}
      <div hidden={open} className={open ? "hidden" : "flex min-h-0 flex-1 flex-col"}>{children}</div>
    </div>
  );
}
