# Testing Strategy

GoSmart uses Vitest for all test execution, Supertest for Express integration tests, Testing Library with jsdom for React behavior, and a real isolated PostgreSQL 17 database for Prisma integration tests.

## Isolation

Local tests use the `postgres-test` Compose service on `127.0.0.1:5433` with database `gosmart_test`. Its data directory is a temporary in-memory filesystem and is separate from the persistent development database on port 5432. Before running tests, the root test runner:

1. Requires the test database name to end in `_test`.
2. Rejects a test URL equal to the development URL.
3. Starts the local test service outside CI.
4. Applies all committed Prisma migrations.
5. passes the isolated URL to Vitest as both `DATABASE_URL` and `TEST_DATABASE_URL`.

Vitest repeats the URL and `_test` checks before cleanup. Each test starts with empty user-owned and evaluation-event data, and the Prisma connection is disconnected after each test file. After Vitest exits, the local runner stops `postgres-test`, which discards its temporary filesystem. These guards prevent automated cleanup from targeting development records.

## Test coverage

- Database integration tests exercise CRUD across all eight models, foreign keys, unique and check constraints, one-to-zero-or-one relationships, cascades, and independent evaluation events.
- API integration tests exercise both health endpoints and verify that database failures return a credential-safe HTTP 503 response.
- Authentication integration tests exercise registration, login, logout, authenticated identity, input and origin validation, Argon2id password storage, hashed session tokens, cookie attributes, expiration, atomic replacement, and rate limiting.
- Frontend tests exercise login and registration validation, successful and failed authentication, session restoration, protected-route redirects, password visibility, relative API requests, and logout.
- Map component tests replace MapLibre with a deterministic in-process mock and exercise explicit worker registration, the OSM Bright style configuration, St. John's default viewport, standard controls, missing-key guidance, loading and initialization failures, and unmount cleanup without external API calls. Browser verification remains necessary for Vite worker loading and WebGL rendering because jsdom cannot exercise either feature.
- Geolocation tests replace the browser API with deterministic success, permission-denied, unavailable, timeout, and unsupported-browser responses. They verify one-shot positioning, the blue marker/accuracy data, recentering, manual map selection, safe errors, and that continuous tracking is never started.
- Place-provider unit tests mock `fetch` and verify Geoapify URL construction, normalization, invalid-result filtering, empty results, server-only credentials, timeout classification, and safe upstream failures.
- Place API integration tests use authenticated sessions with mocked provider methods. They cover autocomplete, forward and reverse geocoding, validation, authentication, timeout responses, and credential-safe errors.
- Frontend place tests use mocked relative API responses to verify the 300 ms debounce, suggestion selection, empty results, safe failures, and origin/destination map markers without external calls.
- Routing-provider unit tests validate ordered Geoapify waypoint construction, normalized multi-leg geometry, totals, instructions, malformed upstream responses, and timeout classification without external calls.
- Route API integration tests cover trusted-origin and session enforcement, single-destination and ordered multi-stop calculations, coordinate and waypoint limits, rate limiting, and safe not-found/timeout/unavailable responses.
- Frontend route tests cover coordinate-only request serialization, adding/removing/reordering stops, direction summaries, route and waypoint layers, complete-route camera fitting, and immediate invalidation after location changes.
- Test TypeScript is checked as part of the root `npm run typecheck` command.
- GitHub Actions provisions an isolated PostgreSQL service, applies migrations through `npm test`, then runs tests, type checking, and production builds.

## Commands

```bash
npm test            # Run backend and frontend suites with verbose output
npm run test:watch  # Watch backend and frontend suites together
npm run test:web    # Run only the jsdom frontend suite
npm run test:api    # Run only the isolated-database backend suite
npm run typecheck   # Check application and test TypeScript
```

If a test process is forcibly terminated before its cleanup handler runs, stop the test container manually:

```bash
docker compose stop postgres-test
```

## Known dependency warning

Prisma 7.10.1 can trigger a `pg` 8 deprecation warning when a relation-heavy query executes inside an interactive transaction. This is an upstream `@prisma/adapter-pg` concurrency issue and is expected to become incompatible with `pg` 9. GoSmart remains on `pg` 8 and avoids the affected query pattern while the upstream issue is unresolved; no warning is produced by the permanent test suite.
