import { useState } from "react";
import { BrandMark } from "../components/BrandMark";
import { useAuth } from "../features/auth/useAuth";

export function DashboardPage() {
  const { user, logout } = useAuth();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  async function handleLogout() {
    setIsLoggingOut(true);
    setLogoutError(null);
    try {
      await logout();
    } catch {
      setLogoutError("We couldn't sign you out. Please try again.");
    } finally {
      setIsLoggingOut(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
          <BrandMark />
          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={isLoggingOut}
            className="rounded-md px-4 py-2 text-sm font-medium text-blue-600 transition hover:bg-blue-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:text-slate-400"
          >
            {isLoggingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-5 py-8 sm:px-8 sm:py-10">
        <section>
          <p className="text-sm text-slate-500">Your GoSmart dashboard</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight text-slate-900">
            Hi, {user?.name}.
          </h1>
          <p className="mt-2 max-w-2xl text-slate-600">
            You're signed in. Your trip-planning workspace will appear here in
            the next module.
          </p>
        </section>

        {logoutError ? (
          <p
            role="alert"
            className="mt-6 max-w-lg rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            {logoutError}
          </p>
        ) : null}

        <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(18rem,0.8fr)_minmax(0,1.4fr)]">
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-blue-50 text-blue-600">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-6 w-6"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="6" cy="18" r="2" />
                <circle cx="18" cy="6" r="2" />
                <path d="M7.5 16.5 16.5 7.5" />
              </svg>
            </div>
            <h2 className="mt-5 text-lg font-semibold">Plan a trip</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Soon you'll be able to add a destination and let GoSmart organize
              the route.
            </p>
            <p className="mt-6 text-sm font-medium text-slate-400">
              Trip planning coming soon
            </p>
          </section>

          <section className="flex min-h-72 flex-col items-center justify-center rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-500">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-6 w-6"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z" />
                <path d="M9 3v15M15 6v15" />
              </svg>
            </div>
            <h2 className="mt-4 text-lg font-semibold">Your route will appear here</h2>
            <p className="mt-2 max-w-md text-sm leading-6 text-slate-500">
              This space is reserved for the interactive map and route details
              in a future module.
            </p>
          </section>
        </div>

        <p className="mt-6 text-sm font-medium text-slate-600">
          Authenticated as {user?.email}
        </p>
      </div>
    </main>
  );
}
