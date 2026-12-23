import { createHash, randomBytes } from "node:crypto";
import type { CookieOptions, Request, Response } from "express";
import type { Prisma } from "../generated/prisma/client.js";
import { getPrismaClient } from "../database.js";
import { getAuthConfig } from "./auth.validation.js";

export const SESSION_COOKIE_NAME = "gosmart_session";

export interface IssuedSession {
  expiresAt: Date;
  token: string;
}

type SessionDatabase = Prisma.TransactionClient | ReturnType<typeof getPrismaClient>;

function createSessionCredentials(): IssuedSession & { tokenHash: string } {
  const { sessionLifetimeSeconds } = getAuthConfig();
  const token = randomBytes(32).toString("base64url");

  return {
    token,
    tokenHash: hashSessionToken(token),
    expiresAt: new Date(Date.now() + sessionLifetimeSeconds * 1_000),
  };
}

function sessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secure: getAuthConfig().isProduction,
  };
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createSession(
  userId: string,
  database: SessionDatabase = getPrismaClient(),
): Promise<IssuedSession> {
  const credentials = createSessionCredentials();

  await database.session.create({
    data: {
      userId,
      tokenHash: credentials.tokenHash,
      expiresAt: credentials.expiresAt,
    },
  });

  return { token: credentials.token, expiresAt: credentials.expiresAt };
}

export async function replaceSession(userId: string): Promise<IssuedSession> {
  const prisma = getPrismaClient();
  const credentials = createSessionCredentials();

  await prisma.$transaction([
    prisma.session.deleteMany({ where: { userId } }),
    prisma.session.create({
      data: {
        userId,
        tokenHash: credentials.tokenHash,
        expiresAt: credentials.expiresAt,
      },
    }),
  ]);

  return { token: credentials.token, expiresAt: credentials.expiresAt };
}

export async function deleteSession(token: string): Promise<void> {
  await getPrismaClient().session.deleteMany({
    where: { tokenHash: hashSessionToken(token) },
  });
}

export async function findAuthenticatedUser(token: string) {
  const prisma = getPrismaClient();
  const tokenHash = hashSessionToken(token);
  const session = await prisma.session.findUnique({
    where: { tokenHash },
    select: {
      sessionId: true,
      expiresAt: true,
      user: {
        select: {
          userId: true,
          name: true,
          email: true,
        },
      },
    },
  });

  if (!session) {
    return null;
  }

  if (session.expiresAt.getTime() <= Date.now()) {
    await prisma.session.deleteMany({ where: { sessionId: session.sessionId } });
    return null;
  }

  return { sessionId: session.sessionId, user: session.user };
}

export function readSessionToken(request: Request): string | undefined {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) {
    return undefined;
  }

  for (const cookie of cookieHeader.split(";")) {
    const separatorIndex = cookie.indexOf("=");
    if (separatorIndex < 0) {
      continue;
    }

    const name = cookie.slice(0, separatorIndex).trim();
    if (name !== SESSION_COOKIE_NAME) {
      continue;
    }

    const value = cookie.slice(separatorIndex + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export function setSessionCookie(
  response: Response,
  token: string,
  expiresAt: Date,
): void {
  response.cookie(SESSION_COOKIE_NAME, token, {
    ...sessionCookieOptions(),
    expires: expiresAt,
  });
}

export function clearSessionCookie(response: Response): void {
  response.clearCookie(SESSION_COOKIE_NAME, sessionCookieOptions());
}
