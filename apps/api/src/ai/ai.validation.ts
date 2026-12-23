import { z } from "zod";

export const chatMessageSchema = z.object({
  message: z.string().trim().min(1).max(2_000),
  currentLocation: z.object({
    id: z.string().min(1).max(500), label: z.string().min(1).max(500),
    latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
    resultType: z.string().min(1).max(100),
    capturedAt: z.string().datetime().optional(),
    accuracyMeters: z.number().nonnegative().optional(),
  }).nullable().optional(),
  continuePlanning: z.boolean().optional(),
  locationStatus: z.enum(["granted", "denied", "unavailable", "timeout", "stale"]).optional(),
});

const aiEnvironmentSchema = z.object({
  OPENAI_API_KEY: z.string().trim().min(1),
  OPENAI_MODEL: z.string().trim().min(1),
  OPENAI_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
});

export class AiConfigurationError extends Error {
  readonly code = "AI_CONFIGURATION_ERROR";
}

export function getAiConfig() {
  const environment = aiEnvironmentSchema.safeParse(process.env);
  if (!environment.success) {
    const invalidVariables = environment.error.issues
      .map((issue) => issue.path[0])
      .filter((name): name is string => typeof name === "string")
      .join(", ");
    throw new AiConfigurationError(
      `Missing or invalid AI environment variables: ${invalidVariables}`,
    );
  }

  return {
    apiKey: environment.data.OPENAI_API_KEY,
    model: environment.data.OPENAI_MODEL,
    timeoutMs: environment.data.OPENAI_TIMEOUT_MS,
  };
}
