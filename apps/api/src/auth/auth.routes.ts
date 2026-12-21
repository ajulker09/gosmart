import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import {
  requireAuthentication,
  requireTrustedOrigin,
} from "./auth.middleware.js";
import {
  DuplicateEmailError,
  InvalidCredentialsError,
  loginUser,
  registerUser,
} from "./auth.service.js";
import {
  clearSessionCookie,
  deleteSession,
  readSessionToken,
  setSessionCookie,
} from "./session.service.js";
import { loginSchema, registerSchema } from "./auth.validation.js";

export const registerRateLimit = rateLimit({
  windowMs: 15 * 60 * 1_000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many registration attempts" },
});

export const loginRateLimit = rateLimit({
  windowMs: 15 * 60 * 1_000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many login attempts" },
});

export const authRouter = Router();

authRouter.post(
  "/register",
  requireTrustedOrigin,
  registerRateLimit,
  async (request, response) => {
    const parsed = registerSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "Invalid registration request" });
      return;
    }

    try {
      const result = await registerUser(parsed.data);
      setSessionCookie(response, result.session.token, result.session.expiresAt);
      response.status(201).json({ user: result.user });
    } catch (error) {
      if (error instanceof DuplicateEmailError) {
        response
          .status(409)
          .json({ error: "An account with this email already exists" });
        return;
      }

      console.error("Registration failed");
      response.status(503).json({ error: "Registration service unavailable" });
    }
  },
);

authRouter.post(
  "/login",
  requireTrustedOrigin,
  loginRateLimit,
  async (request, response) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "Invalid login request" });
      return;
    }

    try {
      const result = await loginUser(parsed.data);
      setSessionCookie(response, result.session.token, result.session.expiresAt);
      response.json({ user: result.user });
    } catch (error) {
      if (error instanceof InvalidCredentialsError) {
        response.status(401).json({ error: "Invalid email or password" });
        return;
      }

      console.error("Login failed");
      response.status(503).json({ error: "Login service unavailable" });
    }
  },
);

authRouter.post("/logout", requireTrustedOrigin, async (request, response) => {
  const token = readSessionToken(request);

  try {
    if (token) {
      await deleteSession(token);
    }
    clearSessionCookie(response);
    response.status(204).end();
  } catch {
    clearSessionCookie(response);
    console.error("Logout failed");
    response.status(503).json({ error: "Logout service unavailable" });
  }
});

authRouter.get("/me", requireAuthentication, (request, response) => {
  response.json({ user: request.authenticatedUser });
});
