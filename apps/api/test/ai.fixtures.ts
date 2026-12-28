import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import type { Model, ModelStep, TripUpdate } from "../src/ai/agent-contracts.js";

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

export function call(name: string, args: unknown = {}): ModelStep {
  return { calls: [{ id: randomUUID(), name, args }], text: "" };
}

export function update(args: TripUpdate): ModelStep {
  return call("update_trip", args);
}

export function reply(text: string): ModelStep {
  return { calls: [], text };
}

export function scriptedModel(...steps: (ModelStep | Model)[]) {
  const model = vi.fn<Model>();
  for (const step of steps) {
    if (typeof step === "function") model.mockImplementationOnce(step);
    else model.mockResolvedValueOnce(step);
  }
  return model.mockRejectedValue(new Error("Unexpected model request"));
}
