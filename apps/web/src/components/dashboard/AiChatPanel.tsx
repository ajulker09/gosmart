export function AiChatPanel() {
  return (
    <section aria-label="AI Chat" className="flex h-full min-h-0 flex-col bg-white">
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6 text-center">
        <div className="max-w-xs">
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-blue-50 text-blue-600">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z" />
              <path d="M8 10h.01M12 10h.01M16 10h.01" />
            </svg>
          </span>
          <h2 className="mt-4 text-lg font-semibold text-slate-900">Plan with GoSmart</h2>
          <p className="mt-2 text-sm leading-6 text-slate-500">
            Conversational trip planning will be available in a future module. Use Directions to plan a route now.
          </p>
        </div>
      </div>
      <div className="shrink-0 border-t border-slate-200 bg-white p-4">
        <div className="flex items-center gap-2 rounded-full border border-slate-300 bg-slate-50 p-1.5 pl-4">
          <input
            aria-label="Message GoSmart"
            disabled
            placeholder="Ask GoSmart…"
            className="min-w-0 flex-1 bg-transparent text-sm text-slate-500 outline-none placeholder:text-slate-400"
          />
          <button
            type="button"
            aria-label="Send message"
            disabled
            className="grid h-9 w-9 place-items-center rounded-full bg-slate-300 text-white"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m22 2-7 20-4-9-9-4Z" />
              <path d="M22 2 11 13" />
            </svg>
          </button>
        </div>
        <p className="mt-2 text-center text-xs text-slate-400">AI chat is not enabled yet.</p>
      </div>
    </section>
  );
}
