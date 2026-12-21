import { z } from "zod";

const emailSchema = z
  .string()
  .trim()
  .max(254)
  .email()
  .transform((email) => email.toLowerCase());

export const registerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: emailSchema,
  password: z.string().min(12).max(128),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

const authEnvironmentSchema = z.object({
  APP_ORIGIN: z.string().url().default("http://localhost:5173"),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  SESSION_LIFETIME_SECONDS: z.coerce
    .number()
    .int()
    .min(300)
    .max(2_592_000)
    .default(604_800),
});

export interface AuthConfig {
  appOrigin: string;
  isProduction: boolean;
  sessionLifetimeSeconds: number;
}

export function getAuthConfig(): AuthConfig {
  const environment = authEnvironmentSchema.parse(process.env);

  return {
    appOrigin: new URL(environment.APP_ORIGIN).origin,
    isProduction: environment.NODE_ENV === "production",
    sessionLifetimeSeconds: environment.SESSION_LIFETIME_SECONDS,
  };
}

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
