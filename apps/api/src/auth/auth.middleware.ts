import type { NextFunction, Request, Response } from "express";
import { getAuthConfig } from "./auth.validation.js";
import {
  findAuthenticatedUser,
  readSessionToken,
} from "./session.service.js";

export interface AuthenticatedUser {
  userId: string;
  name: string;
  email: string;
}

declare global {
  namespace Express {
    interface Request {
      authenticatedUser?: AuthenticatedUser;
      authenticatedSessionId?: string;
    }
  }
}

function requestSourceOrigin(request: Request): string | undefined {
  const origin = request.get("origin");
  if (origin) {
    try {
      return new URL(origin).origin;
    } catch {
      return undefined;
    }
  }

  const referer = request.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export function requireTrustedOrigin(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  if (requestSourceOrigin(request) !== getAuthConfig().appOrigin) {
    response.status(403).json({ error: "Invalid request origin" });
    return;
  }

  next();
}

export async function requireAuthentication(
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> {
  const token = readSessionToken(request);
  if (!token) {
    response.status(401).json({ error: "Authentication required" });
    return;
  }

  try {
    const user = await findAuthenticatedUser(token);
    if (!user) {
      response.status(401).json({ error: "Authentication required" });
      return;
    }

    request.authenticatedUser = user.user;
    request.authenticatedSessionId = user.sessionId;
    next();
  } catch {
    console.error("Authentication lookup failed");
    response.status(503).json({ error: "Authentication service unavailable" });
  }
}
