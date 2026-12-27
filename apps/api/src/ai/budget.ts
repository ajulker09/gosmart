import { randomUUID } from "node:crypto";
import type { PlanningPhase } from "@gosmart/shared";

export const SOFT_TARGET_MS = 10_000;

function planningDeadline() {
  const ms = Number(process.env.AI_PLANNING_TIMEOUT_MS ?? 60_000);
  return Number.isInteger(ms) && ms >= 1_000 && ms <= 60_000 ? ms : 60_000;
}

export class RequestDeadlineError extends Error {}
export class RequestCancelledError extends Error {}

export class RequestBudget {
  readonly id = randomUUID();
  readonly started = performance.now();
  readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  readonly models: { phase: string; ms: number }[] = [];
  readonly tools: { name: string; ms: number; cached: boolean; outcome: string }[] = [];
  readonly usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  constraintMs = 0;
  replans = 0;
  failure: string | undefined;
  model = "";
  private readonly timer: ReturnType<typeof setTimeout>;

  firstProgressMs: number | null = null;
  private phase?: PlanningPhase;
  onProgress?: (phase: PlanningPhase) => void;

  progress(phase: PlanningPhase) {
    this.remaining();
    if (this.phase === phase) return;
    this.phase = phase;
    this.firstProgressMs ??= Math.round(performance.now() - this.started);
    this.onProgress?.(phase);
  }

  constructor(readonly durationMs = planningDeadline()) {
    this.timer = setTimeout(() => this.controller.abort(new RequestDeadlineError()), durationMs);
    this.timer.unref();
  }

  remaining(minimum = 1) {
    const ms = Math.floor(this.durationMs - (performance.now() - this.started));
    if (ms < minimum) this.controller.abort(new RequestDeadlineError());
    this.signal.throwIfAborted();
    return ms;
  }

  cancel() {
    this.controller.abort(new RequestCancelledError());
  }

  close() {
    clearTimeout(this.timer);
  }

  async wait<T>(work: Promise<T>): Promise<T> {
    this.remaining();
    let abort!: () => void;
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(this.signal.reason);
      this.signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([work, stopped]);
    } finally {
      this.signal.removeEventListener("abort", abort);
    }
  }
}
