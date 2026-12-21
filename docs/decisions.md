# Architectural Decisions

This file records decisions that shape the project. Update it when a choice has meaningful long-term consequences.

## 001 — npm workspaces monorepo

**Status:** Accepted

**Decision:** Keep the frontend, backend, and shared contracts in one repository managed by npm workspaces.

**Rationale:** One install and one lockfile keep local development simple. Workspace boundaries still make ownership clear, while shared contracts can be consumed without publishing a package.

## 002 — TypeScript project references

**Status:** Accepted

**Decision:** Use a root TypeScript build that references each workspace, with strict compiler settings in every workspace.

**Rationale:** Project references provide a single type-check command and make workspace boundaries explicit. Strict checking catches mismatched assumptions early.

## 003 — Shared health contract

**Status:** Superseded in part by decision 013

**Decision:** Define the health endpoint response in `@gosmart/shared` and import it as a type from both applications.

**Rationale:** This small, real cross-boundary contract demonstrates the purpose of the shared package without adding a schema library before runtime validation is needed.

## 004 — Development proxy

**Status:** Accepted

**Decision:** The browser calls `/api/...`; Vite proxies these requests to Express during development.

**Rationale:** Relative URLs keep frontend code independent of a local backend hostname and avoid local cross-origin setup. Production routing is deliberately deferred until deployment requirements exist.

## 005 — Minimal HTTP API

**Status:** Superseded in part by decisions 009 and 010

**Decision:** Use Express with built-in JSON parsing and no database, authentication, AI, mapping, or additional middleware yet.

**Rationale:** Express provides the requested HTTP foundation. Limiting the initial surface area makes the request flow easy to understand and avoids speculative dependencies.

## 006 — Tailwind CSS through its Vite plugin

**Status:** Accepted

**Decision:** Integrate Tailwind CSS using the official Vite plugin and a single CSS import.

**Rationale:** This is Tailwind's direct Vite integration and requires no project-specific Tailwind configuration for the current interface.

## 007 — Vite's built-in React compilation

**Status:** Accepted

**Decision:** Compile React TSX with Vite's built-in esbuild pipeline instead of adding a React-specific transform plugin.

**Rationale:** The current interface does not need plugin-provided Fast Refresh or custom Babel transforms. Vite already understands TSX, so omitting the plugin keeps the initial dependency set smaller. It can be added later if its development features become valuable.

## 008 — Local PostgreSQL through Docker Compose

**Status:** Accepted

**Decision:** Run PostgreSQL 17 locally through Docker Compose, bind it only to `127.0.0.1`, and persist its data in a named Docker volume. Compose reads development credentials from the root `.env` file.

**Rationale:** A single container gives developers a reproducible database version without introducing application-level database dependencies yet. The localhost-only port limits network exposure, while the named volume keeps local data across container recreation.

## 009 — Prisma with the PostgreSQL driver adapter

**Status:** Accepted

**Decision:** Use Prisma 7 with its PostgreSQL driver adapter in the API workspace. Generate the client inside the API source tree, exclude generated code from version control, and create one client lazily for reuse by backend requests.

**Rationale:** Prisma 7 requires a driver adapter for direct PostgreSQL connections. Lazy client creation preserves the existing database-independent health endpoint when database configuration is missing, while a singleton avoids creating a connection pool per request. Generating during install and API builds keeps generated code synchronized without committing it.

## 010 — Registered-user planning and trip schema

**Status:** Accepted

**Decision:** Model registered users, separate one-per-user authentication and planning sessions, retained trips with uniformly represented stops, structured routing preferences, flexible personal preferences, and user-independent evaluation events. Store temporary planning context as PostgreSQL JSONB and do not retain permanent conversation history.

**Rationale:** The design keeps the assessment scope achievable while preserving clear ownership, privacy boundaries, and future product behavior. One active session of each kind removes premature multi-session complexity. Dynamic preference categories support evolving user needs, while explicit intent and confirmation are required before later AI orchestration persists conversational preferences.

The design was developed collaboratively in an interactive AI-assisted discussion. The project owner reviewed and approved the scope reduction, temporary conversation retention, preference-management approach, dynamic categories, and explicit preference-intent requirement. Database constraints are implemented now; cleanup workflows, confirmation UX, authentication, orchestration, and navigation behavior are deferred.

## 011 — Real isolated PostgreSQL for integration tests

**Status:** Accepted

**Decision:** Run database and API integration tests against a dedicated PostgreSQL 17 test service and apply the same committed migrations used by development. Require an `_test` database suffix and reject the development URL before any test cleanup.

**Rationale:** A real PostgreSQL instance verifies native enums, JSONB, foreign keys, indexes, cascades, and manual check constraints that an in-memory substitute would not reproduce faithfully. A separate port, temporary data filesystem, URL guards, per-test cleanup, and explicit connection teardown protect development data while keeping tests repeatable locally and in CI.

## 012 — Cookie-backed server sessions

**Status:** Accepted

**Decision:** Authenticate registered users with Argon2id password hashes and one database-backed session per user. Send a cryptographically random session token only through an HTTP-only, host-only, `SameSite=Lax` cookie; store only its SHA-256 lookup hash. Replace the previous session atomically on login and use exact configured-origin checks for state-changing authentication requests.

**Rationale:** Server-side sessions make logout, expiration, and single-session invalidation explicit. Argon2id is purpose-built for password storage, while high-entropy session tokens need a fast one-way lookup hash rather than password hashing. SameSite cookies, production-only `Secure`, exact `Origin`/`Referer` validation, bounded JSON input, Zod validation, and per-IP rate limits provide layered protection without adding frontend or multi-session complexity.

The default lifetime is seven days and can be configured from five minutes through 30 days. Session renewal, password reset, email verification, multi-factor authentication, and distributed rate-limit storage are deferred until their product or deployment requirements are defined.

## 013 — Frontend authentication state and routing

**Status:** Accepted

**Decision:** Use React Router for public and protected routes, and one React context as the client-side source of authenticated user identity and session-check status. Restore identity from `GET /api/auth/me` before rendering protected content and keep frontend API types local with runtime response validation.

**Rationale:** The server's HTTP-only cookie remains the authority, so the browser stores no password or session token in JavaScript-accessible storage. A single context avoids duplicated session requests and inconsistent route state. Loading-aware guards prevent protected-content flashes, while local runtime checks treat API JSON as untrusted without creating a shared contract until both workspaces consume one deliberately.

The dashboard is intentionally a temporary authenticated landing page. Maps, planning state, navigation, AI behavior, password recovery, and complete account settings remain deferred.

## 014 — Practical Material-inspired frontend foundation

**Status:** Accepted

**Decision:** Use a light interface with straight full-width app bars, white surfaces, blue primary actions, restrained corner radii, limited elevation, and familiar form patterns. Keep these choices in reusable layout, field, button, loading, and branding components.

**Rationale:** GoSmart should read as an everyday navigation utility rather than a technology landing page. A quiet surface hierarchy and conventional navigation make authentication easier to understand, while the dashboard's responsive content shell can later accommodate a map and trip controls without redesigning the global app structure. Google products and Material Design inform interaction familiarity, but GoSmart retains its own name, mark, language, and visual identity.
