import { type FormEvent, useRef, useState } from "react";
import type { LocationResult, SavedTrip, TripProposal } from "@gosmart/shared";
import { confirmProposal, rejectProposal, sendChatMessage } from "../../api/ai";

interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  text: string;
}

export function AiChatPanel({ currentLocation = null, onProposalChange = () => undefined, onTripConfirmed = () => undefined }: {
  currentLocation?: LocationResult | null;
  onProposalChange?: (proposal: TripProposal | null) => void;
  onTripConfirmed?: (trip: SavedTrip) => void;
} = {}) {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextMessageId = useRef(0);
  const [proposal, setProposal] = useState<TripProposal | null>(null);
  const [proposalStatus, setProposalStatus] = useState<"idle" | "working">("idle");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = input.trim();
    if (!message || isLoading) return;

    setMessages((current) => [
      ...current,
      { id: nextMessageId.current++, role: "user", text: message },
    ]);
    setInput("");
    setError(null);
    setIsLoading(true);

    try {
      const response = await sendChatMessage(message, currentLocation);
      setMessages((current) => [
        ...current,
        {
          id: nextMessageId.current++,
          role: "assistant",
          text: response.message,
        },
      ]);
      setProposal(response.proposal);
      onProposalChange(response.proposal);
    } catch (requestError) {
      setError(
        requestError instanceof DOMException && requestError.name === "TimeoutError"
          ? "AI response timed out. Please try again."
          : requestError instanceof Error
            ? requestError.message
            : "AI chat is temporarily unavailable. Please try again.",
      );
    } finally {
      setIsLoading(false);
    }
  }

  async function handleConfirm() {
    if (!proposal) return;
    setProposalStatus("working"); setError(null);
    try { const trip = await confirmProposal(proposal); onTripConfirmed(trip); setProposal(null); }
    catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Trip confirmation failed."); }
    finally { setProposalStatus("idle"); }
  }

  async function handleReject() {
    if (!proposal) return;
    setProposalStatus("working"); setError(null);
    try { await rejectProposal(proposal); setProposal(null); onProposalChange(null); }
    catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Proposal rejection failed."); }
    finally { setProposalStatus("idle"); }
  }

  return (
    <section aria-label="AI Chat" className="flex h-full min-h-0 flex-col bg-white">
      <div aria-live="polite" className="min-h-0 flex-1 overflow-y-auto p-4">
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
                Send a message and GoSmart will briefly acknowledge it.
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
              </li>
            ))}
            {isLoading ? (
              <li className="w-fit rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-500">
                GoSmart is responding…
              </li>
            ) : null}
          </ol>
        )}
      </div>
      <form onSubmit={(event) => void handleSubmit(event)} className="shrink-0 border-t border-slate-200 bg-white p-4">
        {proposal ? (
          <section aria-label="AI trip proposal" className="mb-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">
            <p className="font-semibold text-slate-900">Trip proposal · revision {proposal.revision}</p>
            <p className="mt-1 text-slate-700">{proposal.origin.label} → {proposal.destination.label}</p>
            <p className="mt-1 text-xs text-slate-600">{Math.round(proposal.totalDistanceMeters / 100) / 10} km · {Math.round(proposal.estimatedDrivingDurationSeconds / 60)} min driving</p>
            <div className="mt-3 flex gap-2">
              <button type="button" disabled={proposalStatus === "working"} onClick={() => void handleConfirm()} className="rounded-md bg-blue-600 px-3 py-2 font-medium text-white disabled:bg-slate-300">Confirm trip</button>
              <button type="button" disabled={proposalStatus === "working"} onClick={() => void handleReject()} className="rounded-md border border-slate-300 bg-white px-3 py-2 font-medium text-slate-700 disabled:text-slate-400">Reject</button>
            </div>
          </section>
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
            disabled={isLoading || !input.trim()}
            className="grid h-9 w-9 place-items-center rounded-full bg-blue-600 text-white transition hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m22 2-7 20-4-9-9-4Z" />
              <path d="M22 2 11 13" />
            </svg>
          </button>
        </div>
        <p className="mt-2 text-center text-xs text-slate-400">Messages are sent as standalone requests.</p>
      </form>
    </section>
  );
}
