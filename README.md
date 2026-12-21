# GoSmart

GoSmart is an agentic AI-powered navigation web application. This repository currently contains a React frontend, an Express API, shared TypeScript contracts, local PostgreSQL infrastructure, the initial application database schema, backend authentication, and a Prisma connectivity check. Frontend authentication pages, AI orchestration, maps, and navigation workflows are intentionally not implemented yet.

## Prerequisites

- Node.js 24 or newer (developed with 25.2.0)
- npm 11 or newer (developed with 11.6.2)
- Docker with Docker Compose

## Setup

From the repository root:

```bash
npm install
cp .env.example .env
npm run dev
```

The frontend and API can use their default ports without an environment file. Both development servers read the root file when it is present, and the local database configuration described below requires it. Open `http://localhost:5173`. The page should report that the backend is connected. The API health endpoint is available directly at `http://localhost:3001/api/health`.

The Vite development server forwards browser requests beginning with `/api` to Express. This avoids cross-origin configuration during local development and gives the frontend a stable relative API URL.

## Local database

Copy `.env.example` to `.env` before starting PostgreSQL. The checked-in credentials are development-only placeholders and must not be used in a shared or deployed environment.

Start PostgreSQL in the background:

```bash
docker compose up -d postgres
```

Check the container status and verify that PostgreSQL accepts connections:

```bash
docker compose ps postgres
docker compose exec postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

The service is healthy when `docker compose ps postgres` reports `healthy` and `pg_isready` reports `accepting connections`. PostgreSQL is available to local tools at `localhost:5432`; it is not exposed on external network interfaces.

With PostgreSQL running, start the application and verify Prisma connectivity from another terminal:

```bash
npm run dev
curl --fail http://localhost:3001/api/health/db
```

A successful check returns:

```json
{"status":"ok","database":"connected"}
```

If PostgreSQL is unavailable or `DATABASE_URL` is invalid, the endpoint returns HTTP `503` with a generic response that does not expose connection details. The existing `GET /api/health` endpoint remains independent of the database.

Stop the database container:

```bash
docker compose down
```

The named `postgres_data` volume preserves database files when the container is stopped or removed.

## Authentication API

Authentication uses registered accounts and one active server-side session per user. Passwords must contain 12–128 characters and are stored only as Argon2id hashes. Email addresses are trimmed and converted to lowercase. Sessions last seven days by default; set `SESSION_LIFETIME_SECONDS` to a value from 300 through 2,592,000 seconds to change the lifetime.

Session tokens are returned only in the `gosmart_session` cookie. The cookie is HTTP-only, `SameSite=Lax`, host-only, scoped to `/`, and marked `Secure` when `NODE_ENV=production`. State-changing authentication requests must include an `Origin` or `Referer` matching `APP_ORIGIN`.

Register and retain the returned cookie:

```bash
curl -i -c /tmp/gosmart-cookies.txt \
  -H 'Origin: http://localhost:5173' \
  -H 'Content-Type: application/json' \
  -d '{"name":"Ada Lovelace","email":"ada@example.com","password":"correct-horse-battery-staple"}' \
  http://localhost:3001/api/auth/register
```

Successful registration returns HTTP `201`:

```json
{"user":{"userId":"<uuid>","name":"Ada Lovelace","email":"ada@example.com"}}
```

Login replaces any previous session atomically:

```bash
curl -i -c /tmp/gosmart-cookies.txt \
  -H 'Origin: http://localhost:5173' \
  -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","password":"correct-horse-battery-staple"}' \
  http://localhost:3001/api/auth/login
```

Read the authenticated identity or log out:

```bash
curl -b /tmp/gosmart-cookies.txt http://localhost:3001/api/auth/me

curl -i -b /tmp/gosmart-cookies.txt \
  -H 'Origin: http://localhost:5173' \
  -X POST http://localhost:3001/api/auth/logout
```

`GET /api/auth/me` returns the same public user shape. Logout returns HTTP `204`, deletes the database session, and expires the cookie. Authentication responses never include password hashes, session-token hashes, or raw session tokens in JSON. Registration is limited to 10 attempts and login to 20 attempts per IP per 15 minutes.

## Automated testing

Automated tests run against the isolated `gosmart_test` PostgreSQL database on `localhost:5433`; they never clean or mutate the development database on port 5432. The test runner starts the test container, applies committed migrations, checks the database name and URL safety guards, and prints every test name through Vitest's verbose reporter.

Run the complete suite once or in watch mode:

```bash
npm test
npm run test:watch
```

The root type-check command also checks test TypeScript. See [docs/testing.md](docs/testing.md) for isolation, database/authentication coverage, CI, and teardown details.

## Commands

```bash
npm run dev        # Run the API and frontend together with file watching
npm run typecheck  # Type-check all TypeScript projects
npm test           # Run all automated tests against isolated PostgreSQL
npm run test:watch # Run automated tests in watch mode
npm run build      # Build shared contracts, API, and frontend
npm run start -w @gosmart/api  # Run the already-built API
npm run prisma:validate -w @gosmart/api  # Validate the Prisma schema
npm exec -w @gosmart/api -- prisma migrate deploy  # Apply pending migrations
```

Production output is written to each workspace's `dist` directory. Vite's `preview` command only previews the frontend build; production deployment and API routing are future concerns.

## Workspaces

- `apps/web` — React user interface, built by Vite and styled with Tailwind CSS
- `apps/api` — Express HTTP API and Prisma client configuration
- `packages/shared` — types shared across application boundaries
- `compose.yaml` — local PostgreSQL development infrastructure
- `docs` — architectural decisions and development documentation

See [docs/database-design.md](docs/database-design.md) for the schema and [docs/decisions.md](docs/decisions.md) for architectural decisions.
