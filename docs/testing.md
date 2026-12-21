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
