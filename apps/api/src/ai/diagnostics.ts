import { randomUUID } from "node:crypto";

export function createCorrelationId(): string {
  return randomUUID();
}

export function shouldLogDiagnostics(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test";
}

export function logDiagnostic(
  correlationId: string,
  event: string,
  details: Record<string, unknown>,
): void {
  if (!shouldLogDiagnostics()) return;
  const payload = redactSecrets(JSON.stringify({ correlationId, ...details }, null, 2));
  console.info(`[AI chat] ${event}\n${payload}`);
}

export function redactSecrets(value: string): string {
  const configuredKeys = [
    process.env.OPENAI_API_KEY, process.env.OPEN_AI_KEY, process.env.GEOAPIFY_API_KEY,
    process.env.VITE_GEOAPIFY_MAP_API_KEY, process.env.POSTGRES_PASSWORD,
    process.env.DATABASE_URL, process.env.TEST_DATABASE_URL,
  ].filter((item): item is string => Boolean(item));
  let sanitized = value;
  for (const key of configuredKeys) {
    sanitized = sanitized.replaceAll(key, "[REDACTED]");
  }
  return sanitized
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
    .replace(/(\b(?:bearer|basic)\s+)[^\s"\\]+/gi, "$1[REDACTED]")
    .replace(/(\b(?:password|api[_ -]?key|secret|token|cookie)\s*[:=]\s*)[^\s,;"\\]+/gi, "$1[REDACTED]")
    .replace(/(\b[a-z]+:\/\/)[^\s/@]+@/gi, "$1[REDACTED]@");
}
