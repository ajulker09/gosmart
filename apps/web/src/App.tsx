import { useEffect, useState } from "react";
import type { HealthResponse } from "@gosmart/shared";

type ConnectionState =
  | { status: "checking" }
  | { status: "connected"; health: HealthResponse }
  | { status: "error" };

export function App() {
  const [connection, setConnection] = useState<ConnectionState>({
    status: "checking",
  });

  useEffect(() => {
    const controller = new AbortController();

    async function checkApi() {
      try {
        const response = await fetch("/api/health", {
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error(`Health check failed with status ${response.status}`);
        }

        const health = (await response.json()) as HealthResponse;
        setConnection({ status: "connected", health });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }

        setConnection({ status: "error" });
      }
    }

    void checkApi();
    return () => controller.abort();
  }, []);

  const statusText =
    connection.status === "checking"
      ? "Checking backend…"
      : connection.status === "connected"
        ? `Backend connected (${connection.health.service})`
        : "Backend unavailable";

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-slate-100">
      <section className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-10 text-center shadow-2xl">
        <p className="mb-3 text-sm font-semibold uppercase tracking-[0.3em] text-emerald-400">
          Navigation, made thoughtful
        </p>
        <h1 className="text-5xl font-bold tracking-tight">GoSmart</h1>
        <div className="mt-8 flex items-center justify-center gap-3 text-sm text-slate-300">
          <span
            aria-hidden="true"
            className={`h-2.5 w-2.5 rounded-full ${
              connection.status === "connected"
                ? "bg-emerald-400"
                : connection.status === "error"
                  ? "bg-rose-400"
                  : "animate-pulse bg-amber-400"
            }`}
          />
          <span>{statusText}</span>
        </div>
      </section>
    </main>
  );
}
