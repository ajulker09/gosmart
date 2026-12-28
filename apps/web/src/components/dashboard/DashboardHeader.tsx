import { useState, type ReactNode } from "react";
import type { AuthUser } from "../../api/auth";
import { BrandMark } from "../BrandMark";

interface DashboardHeaderProps {
  user: AuthUser | null;
  isLoggingOut: boolean;
  logoutError: string | null;
  onLogout: () => void;
  onHistory: () => void;
}

function NavigationIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-[18px] w-[18px]"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export function DashboardHeader({
  user,
  isLoggingOut,
  logoutError,
  onLogout,
  onHistory,
}: DashboardHeaderProps) {
  const [profileOpen, setProfileOpen] = useState(false);
  const initial = user?.name.trim().charAt(0).toUpperCase() || "G";

  return (
    <header className="relative z-40 shrink-0 border-b border-slate-200 bg-white">
      <div className="flex h-14 items-center justify-between px-3 sm:px-4">
        <BrandMark />
        <nav aria-label="Dashboard navigation" className="flex items-center gap-1 sm:gap-2">
          <button
            type="button"
            aria-label="History"
            onClick={onHistory}
            className="btn btn-ghost h-9 px-2.5 sm:px-3"
          >
            <NavigationIcon>
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5M12 7v5l3 2" />
            </NavigationIcon>
            <span className="hidden sm:inline">History</span>
          </button>
          <button
            type="button"
            aria-label="Settings"
            className="btn btn-ghost h-9 px-2.5 sm:px-3"
          >
            <NavigationIcon>
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3V2.8h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z" />
            </NavigationIcon>
            <span className="hidden sm:inline">Settings</span>
          </button>
          <div className="relative ml-1">
            <button
              type="button"
              aria-label="Open profile menu"
              aria-expanded={profileOpen}
              onClick={() => setProfileOpen((open) => !open)}
              className="grid h-8 w-8 place-items-center rounded-full bg-slate-900 text-xs font-semibold text-white transition-colors hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              {initial}
            </button>
            {profileOpen ? (
              <div className="absolute top-10 right-0 w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-slate-200 bg-white p-1.5 shadow-popover">
                <div className="border-b border-slate-100 px-3 py-2.5">
                  <p className="text-sm font-semibold text-slate-900">{user?.name}</p>
                  <p className="mt-0.5 truncate text-xs text-slate-500">{user?.email}</p>
                </div>
                {logoutError ? (
                  <p role="alert" className="alert-error mx-1 mt-2">
                    {logoutError}
                  </p>
                ) : null}
                <button
                  type="button"
                  onClick={onLogout}
                  disabled={isLoggingOut}
                  className="mt-1 w-full rounded-lg px-3 py-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:text-slate-400"
                >
                  {isLoggingOut ? "Signing out…" : "Sign out"}
                </button>
              </div>
            ) : null}
          </div>
        </nav>
      </div>
    </header>
  );
}
