# Testing Strategy

## Wrong-turn verification

Headless Chrome ran the development dashboard against the Express API, isolated PostgreSQL and live Geoapify. Each trip used autocomplete, Directions, Save this trip, the simulator at 120 km/h, Simulate wrong turn and History. The original trip remained associated with the navigation session.

- Toronto, 100 Queen Street West to 220 Yonge Street. The original 385 m drive turned south on Bay Street. The car drove north and turned east on Dundas Street West. The replacement route was about 1.6 km. History showed COMPLETED.
- Toronto, 100 Queen Street West to Meridian Hall via Royal Bank Plaza. The 1,306 m plan retained the stop in the reroute request. The 2,049 m replacement started on Bay Street and continued through Dundas Street West. The stop appeared as visited and History showed COMPLETED.
- Boston, 700 to 500 Boylston Street. The vehicle took a side road before the planned Arlington Street turn. Geoapify returned a 780 m route from the moving car via subsequent intersections. The car reached the destination and History showed COMPLETED. Across 148 observed positions, the largest consecutive displacement was 8.34 m and the largest heading change was 46 degrees. The expected step at this speed is 8.33 m per 250 ms.
- Toronto, City Hall library to Meridian Hall via Royal Bank Plaza. The first branch had already passed when the provider responded. The second search found a connected road and Geoapify supplied a 1,614 m reroute via King Street West. The final run recorded 238 positions, with a maximum step of 8.34 m and a maximum heading change of 45 degrees. History showed the visited stop and completed trip.

An earlier Boston attempt from Congress Street found no matching branch and continued on the original road. Provider snapping and latency can change the outcome. See [decision 032](decisions.md#032--road-following-wrong-turns) for the limits. Automated tests also cover a delayed response, a reversed path, disconnected legs and the distinction between a forward point and an actual stop.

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
- Dashboard tests verify profile-menu logout and confirm selected locations and calculated route results survive switching from Directions to the mounted AI Chat panel and back.
- AI conversation tests cover structured intent extraction, session isolation, current-location requests, stored candidate selection, clarification-loop recovery, nearby and along-route searches, proposal confirmation, and prompt-injection-safe provider labels. Clarification tests cover generic destinations and categories, named places, delegated and nearest selection, travel-time ranking, established preferences, unanswered questions, and later destination changes. Orchestrator tests verify that a generated plan controls tool order and dependencies, and that failed tools produce structured feedback for a revised plan. Constraint tests cover deadline and midnight arrival math, timezone conversion, multiple stop durations, maximum trip duration, detours against a verified baseline, budget and fuel-range arithmetic, unknown budget/accessibility/opening-hours evidence, category-targeted opening-hours evaluation, alternative ranking, bounded waypoint reordering, contradictory constraints, multi-turn constraint preservation and explicit relaxation, LLM-directed replanning, confirmation blocking, and persistence of evaluated constraints. Frontend chat tests cover the browser geolocation resume handshake and the absence of ordinary confirmation for an infeasible proposal. Live frontend checks with OpenAI and Geoapify cover feasible and impossible deadlines, maximum detour against a provider baseline, multiple ordered stops, conflict recovery, unknown evidence, and confirmation into History.
- Live-navigation tests verify geometry projection, remaining guidance, progress along a route that retraces the same road, `watchPosition()` startup and teardown, permission errors, sustained off-route detection, visited-waypoint removal during rerouting, development simulator wrong turns, continued simulator movement along a recalculated route, ordered intermediate stops, and arrival when route endpoints are offset from selected places. Network and geolocation behavior are mocked, so the suite stores no coordinates and calls no external provider.
- Map tests verify that the directional arrow uses movement bearing, that position updates centre the camera, and that navigation draws the remaining route without refitting the camera.
- Trip API integration tests use the isolated PostgreSQL database. They cover atomic ordered-stop saves, repeated and concurrent confirmation-key requests, invalid input, status transitions including restart after completion or cancellation, intermediate-stop persistence, ownership, listing, deletion, authentication, and safe JSON errors for list failures, malformed JSON, and unknown API routes.
- Frontend trip tests cover explicit dashboard saving, reopening a trip from History without a duplicate save, navigation lifecycle updates, cancellation and restart, deletion confirmation, and visited intermediate stops in History.
- Test TypeScript is checked as part of the root `npm run typecheck` command.
- GitHub Actions provisions an isolated PostgreSQL service, applies migrations through `npm test`, then runs tests, type checking, and production builds.

Browser verification uses the development frontend, API, PostgreSQL database, and Geoapify routing provider. It covers authentication, a route with an intermediate stop, saving, simulated navigation, a road-following wrong turn and reroute, arrival, completed history, reopening without duplicate saves, and confirmed deletion. Constraint-aware chat verification also uses live OpenAI and Geoapify requests. Automated tests do not replace this check of map rendering and provider geometry.

Provider limitations observed during live checks: Geoapify often omits prices and wheelchair metadata, so those hard constraints remain unknown; opening hours may be present and are then evaluated against estimated arrival; along-route detours can be zero when the selected stop already lies on the baseline driving path.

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
