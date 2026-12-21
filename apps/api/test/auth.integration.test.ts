import { argon2id, hash, verify } from "argon2";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { getPrismaClient } from "../src/database.js";
import {
  SESSION_COOKIE_NAME,
  hashSessionToken,
} from "../src/auth/session.service.js";

const appOrigin = "http://localhost:5173";
const validPassword = "correct-horse-battery-staple";
const prisma = getPrismaClient();

function findSessionCookie(response: request.Response): string {
  const value = response.headers["set-cookie"];
  const cookies = Array.isArray(value) ? value : value ? [value] : [];
  const sessionCookie = cookies.find((cookie) =>
    cookie.startsWith(`${SESSION_COOKIE_NAME}=`),
  );

  if (!sessionCookie) {
    throw new Error("Expected a session cookie");
  }

  return sessionCookie;
}

function cookiePair(setCookie: string): string {
  const pair = setCookie.split(";", 1)[0];
  if (!pair) {
    throw new Error("Invalid Set-Cookie header");
  }
  return pair;
}

function cookieToken(setCookie: string): string {
  const pair = cookiePair(setCookie);
  const separatorIndex = pair.indexOf("=");
  if (separatorIndex < 0) {
    throw new Error("Invalid session cookie");
  }
  return decodeURIComponent(pair.slice(separatorIndex + 1));
}

async function createCredentialUser(email: string) {
  return prisma.user.create({
    data: {
      name: "Credential Test User",
      email,
      passwordHash: await hash(validPassword, { type: argon2id }),
    },
  });
}

async function registerWithAgent(agent: ReturnType<typeof request.agent>) {
  return agent
    .post("/api/auth/register")
    .set("Origin", appOrigin)
    .send({
      name: "Registered User",
      email: "registered@example.com",
      password: validPassword,
    })
    .expect(201);
}

describe("authentication API integration", () => {
  it("registers a user, hashes credentials, and issues a protected session cookie", async () => {
    const response = await request(app)
      .post("/api/auth/register")
      .set("Origin", appOrigin)
      .send({
        name: "  New User  ",
        email: "  New.User@Example.COM  ",
        password: validPassword,
      })
      .expect(201);

    expect(response.body).toEqual({
      user: {
        userId: expect.any(String),
        name: "New User",
        email: "new.user@example.com",
      },
    });
    expect(response.text).not.toContain("passwordHash");
    expect(response.text).not.toContain("tokenHash");

    const user = await prisma.user.findUniqueOrThrow({
      where: { email: "new.user@example.com" },
    });
    expect(user.passwordHash).not.toBe(validPassword);
    expect(user.passwordHash.startsWith("$argon2id$")).toBe(true);
    expect(await verify(user.passwordHash, validPassword)).toBe(true);

    const setCookie = findSessionCookie(response);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).not.toContain("Secure");

    const rawToken = cookieToken(setCookie);
    const session = await prisma.session.findUniqueOrThrow({
      where: { userId: user.userId },
    });
    expect(session.tokenHash).toBe(hashSessionToken(rawToken));
    expect(session.tokenHash).not.toBe(rawToken);
    expect(response.text).not.toContain(rawToken);
  });

  it("marks session cookies Secure in production", async () => {
    const previousNodeEnvironment = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";

    try {
      const response = await request(app)
        .post("/api/auth/register")
        .set("Origin", appOrigin)
        .send({
          name: "Production Cookie User",
          email: "production-cookie@example.com",
          password: validPassword,
        })
        .expect(201);

      expect(findSessionCookie(response)).toContain("Secure");
    } finally {
      process.env.NODE_ENV = previousNodeEnvironment;
    }
  });

  it("rejects duplicate normalized email addresses", async () => {
    await request(app)
      .post("/api/auth/register")
      .set("Origin", appOrigin)
      .send({
        name: "First User",
        email: "duplicate@example.com",
        password: validPassword,
      })
      .expect(201);

    const response = await request(app)
      .post("/api/auth/register")
      .set("Origin", appOrigin)
      .send({
        name: "Second User",
        email: " DUPLICATE@EXAMPLE.COM ",
        password: validPassword,
      })
      .expect(409);

    expect(response.body).toEqual({
      error: "An account with this email already exists",
    });
    expect(await prisma.user.count()).toBe(1);
  });

  it("rejects invalid registration input without creating a user", async () => {
    const response = await request(app)
      .post("/api/auth/register")
      .set("Origin", appOrigin)
      .send({ name: "", email: "not-an-email", password: "short" })
      .expect(400);

    expect(response.body).toEqual({ error: "Invalid registration request" });
    expect(await prisma.user.count()).toBe(0);
  });

  it("logs in with correct credentials and issues a session cookie", async () => {
    const user = await createCredentialUser("login@example.com");
    const response = await request(app)
      .post("/api/auth/login")
      .set("Origin", appOrigin)
      .send({ email: " LOGIN@EXAMPLE.COM ", password: validPassword })
      .expect(200);

    expect(response.body).toEqual({
      user: {
        userId: user.userId,
        name: user.name,
        email: user.email,
      },
    });
    expect(findSessionCookie(response)).toContain("HttpOnly");
    expect(await prisma.session.count({ where: { userId: user.userId } })).toBe(1);
  });

  it("returns a generic error for incorrect credentials", async () => {
    await createCredentialUser("incorrect@example.com");
    const response = await request(app)
      .post("/api/auth/login")
      .set("Origin", appOrigin)
      .send({ email: "incorrect@example.com", password: "wrong-password" })
      .expect(401);

    expect(response.body).toEqual({ error: "Invalid email or password" });
    expect(response.text).not.toContain("passwordHash");
    expect(await prisma.session.count()).toBe(0);
  });

  it("returns the authenticated user and rejects requests without a session", async () => {
    const agent = request.agent(app);
    const registration = await registerWithAgent(agent);

    const authenticated = await agent.get("/api/auth/me").expect(200);
    expect(authenticated.body).toEqual(registration.body);

    const unauthenticated = await request(app).get("/api/auth/me").expect(401);
    expect(unauthenticated.body).toEqual({ error: "Authentication required" });
  });

  it("rejects and deletes expired sessions", async () => {
    const agent = request.agent(app);
    const registration = await registerWithAgent(agent);
    await prisma.session.update({
      where: { userId: registration.body.user.userId as string },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    const response = await agent.get("/api/auth/me").expect(401);
    expect(response.body).toEqual({ error: "Authentication required" });
    expect(await prisma.session.count()).toBe(0);
  });

  it("invalidates the previous session when a user logs in again", async () => {
    const firstRegistration = await request(app)
      .post("/api/auth/register")
      .set("Origin", appOrigin)
      .send({
        name: "Replacement User",
        email: "replacement@example.com",
        password: validPassword,
      })
      .expect(201);
    const firstCookie = cookiePair(findSessionCookie(firstRegistration));

    const secondLogin = await request(app)
      .post("/api/auth/login")
      .set("Origin", appOrigin)
      .send({ email: "replacement@example.com", password: validPassword })
      .expect(200);
    const secondCookie = cookiePair(findSessionCookie(secondLogin));

    expect(secondCookie).not.toBe(firstCookie);
    await request(app)
      .get("/api/auth/me")
      .set("Cookie", firstCookie)
      .expect(401);
    await request(app)
      .get("/api/auth/me")
      .set("Cookie", secondCookie)
      .expect(200);
    expect(await prisma.session.count()).toBe(1);
  });

  it("logs out, clears the cookie, and invalidates the database session", async () => {
    const agent = request.agent(app);
    await registerWithAgent(agent);

    const logout = await agent
      .post("/api/auth/logout")
      .set("Origin", appOrigin)
      .expect(204);

    const clearCookie = findSessionCookie(logout);
    expect(clearCookie).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/);
    expect(await prisma.session.count()).toBe(0);
    await agent.get("/api/auth/me").expect(401);
  });

  it("rejects state-changing authentication requests without a trusted origin", async () => {
    const response = await request(app)
      .post("/api/auth/register")
      .send({
        name: "CSRF Test User",
        email: "csrf@example.com",
        password: validPassword,
      })
      .expect(403);

    expect(response.body).toEqual({ error: "Invalid request origin" });
    expect(await prisma.user.count()).toBe(0);
  });

  it("rate limits repeated login attempts", async () => {
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      await request(app)
        .post("/api/auth/login")
        .set("Origin", appOrigin)
        .send({
          email: "missing@example.com",
          password: "incorrect-password",
        })
        .expect(401);
    }

    const response = await request(app)
      .post("/api/auth/login")
      .set("Origin", appOrigin)
      .send({
        email: "missing@example.com",
        password: "incorrect-password",
      })
      .expect(429);

    expect(response.body).toEqual({ error: "Too many login attempts" });
  });
});
