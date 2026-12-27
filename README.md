# GoSmart

GoSmart is an agentic AI-powered navigation web application. This repository currently contains a React frontend, an Express API, shared TypeScript contracts, local PostgreSQL infrastructure, the application database schema, cookie-backed authentication, an interactive map, one-shot GPS positioning, place search, route calculation, live navigation, saved-trip history, and a conversational AI planner that produces confirmable trip proposals.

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

The frontend and API can use their default ports without an environment file. Both development servers read the root file when it is present, and the local database configuration described below requires it. Open `http://localhost:5173`; unauthenticated visitors are directed to login. The API health endpoint is available directly at `http://localhost:3001/api/health`.

The Vite development server forwards browser requests beginning with `/api` to Express. This avoids cross-origin configuration during local development and gives the frontend a stable relative API URL.

## Map setup

Set `VITE_GEOAPIFY_MAP_API_KEY` in the root `.env` file before starting the frontend. The key is used by MapLibre GL JS to load Geoapify's OSM Bright map style. Because Vite embeds `VITE_` variables in browser code, this value is a public client credential: create a development key with appropriate HTTP referrer restrictions and never use a privileged server credential.

Set the separate `GEOAPIFY_API_KEY` for backend autocomplete and geocoding. It is read only by Express and is never returned to the browser. In deployed environments, restrict this server credential by the API server's outbound IP where possible. Restart the API after changing it.

After signing in, `/dashboard` displays an interactive map centered on St. John's, Newfoundland. Mouse, touch, keyboard, zoom, compass, fullscreen, and scale controls are provided by MapLibre. OSM Bright shows parks and land use at the city view, detailed building footprints at closer zooms, and progressively more businesses, universities, services, and other points of interest from zooms 14 through 16. Geoapify and its data-provider attribution remain visible in the map corner.

On desktop, the dashboard uses a Google Maps-inspired split layout: the map occupies roughly 70% of the available width and a separately scrollable planning panel occupies the remaining 30%. The panel keeps Directions and AI Chat in mounted tabs so selected locations, waypoints, route results, and partially entered search text survive tab changes. On smaller screens, the map is stacked above the panel. **History** opens saved trips in the planning panel. Settings is currently a navigation placeholder; the profile menu displays the authenticated identity and sign-out action.

### Location and manual origin

Select **My location** to ask the browser for a single current position. When permission is granted, GoSmart centres the map on a blue location marker and draws the reported accuracy radius. The request times out after 10 seconds and does not start continuous tracking. Directions keeps GPS coordinates in the current browser page. AI Chat may send those coordinates, or a newly requested browser position, to the authenticated API when a trip needs a starting point. Coordinates are not written to web storage or PostgreSQL unless the user later confirms a proposal.

If location permission is denied, unavailable, or times out, select **Choose origin**, then click the map. Manual selection uses a blue origin marker without an accuracy circle. Select **Cancel** to leave selection mode. Browser geolocation requires HTTPS in deployed environments; `localhost` is treated as a secure development context.

### Place search and geocoding

The protected dashboard provides origin and destination search fields. Enter at least two characters and pause for 300 milliseconds to see up to five suggestions. Selecting an origin places a blue marker; selecting a destination places a red marker. GPS and map-selected origins are reverse-geocoded for a readable label when possible, but their coordinates remain usable if that lookup fails.

The browser calls authenticated GoSmart endpoints rather than Geoapify directly:

```text
GET /api/places/autocomplete?q=Memorial&limit=5
GET /api/places/geocode?q=Avalon%20Mall&limit=5
GET /api/places/reverse?latitude=47.5615&longitude=-52.7126
```

Search inputs, limits, and coordinates are validated. Requests are limited to 60 per authenticated client per minute and provider requests time out after five seconds. Responses use GoSmart's provider-independent location contract, so future services do not depend on Geoapify response fields.

### Route calculation

After choosing an origin and destination, optionally select **Add stop** to insert up to eight intermediate stopovers. Stops can be removed or moved up and down; the displayed order is sent unchanged to the routing provider. GoSmart never optimizes or rearranges the order automatically. Select **Get directions** to calculate a driving route.

The map draws the route as a blue line, keeps origin, destination, and intermediate-stop markers visible, and fits the complete geometry. A directions card shows total distance, estimated driving time, per-leg instructions, and instruction distances. Changing any selected location, adding/removing a stop, or reordering stops immediately clears the outdated route.

The browser sends authenticated, same-origin requests to:

```text
POST /api/routes/compute
```

Example body:

```json
{
  "origin": { "latitude": 47.5724, "longitude": -52.7322 },
  "destination": { "latitude": 47.5618, "longitude": -52.7544 },
  "waypoints": [{ "latitude": 47.555, "longitude": -52.75 }]
}
```

The endpoint accepts up to eight ordered intermediate waypoints, is limited to 20 requests per authenticated client per minute, and times out upstream calculations after ten seconds. Responses contain provider-independent `MultiLineString` geometry, metres, seconds, legs, and turn-by-turn instructions. Requests require the authenticated session cookie and a trusted application origin. Route geometry is kept in browser memory. A calculated trip is stored only when you explicitly save it.

### Live navigation

After calculating a route, select **Start navigation** to begin continuous browser GPS updates. GoSmart updates the blue position marker, remaining distance, estimated time, and upcoming instruction. During navigation the map draws only the remaining blue route, keeps the camera centred on the moving marker, and shows a directional arrow rotated to the direction of movement. When the browser does not report a heading, the direction is derived from consecutive positions. Select **End navigation** to stop the browser location watch immediately. Tracking also stops on permission denial or when the dashboard unmounts. Location samples remain only in memory and are never persisted.

Three consecutive accurate samples more than 60 metres from the route trigger recalculation through the existing authenticated route endpoint. A 20-second cooldown limits repeated recalculations, obsolete requests are aborted, and already-visited intermediate stops are excluded while unvisited stops retain their original order.

Where a route travels the same road more than once, such as entering and leaving an intermediate stop, progress follows the portion that continues from the previous position so the remaining route keeps shrinking. An intermediate stop is reached when the position is within the arrival distance or route progress has completed that stop's leg. The destination is reached when the position is near the selected destination or near the end of the routed road after at least 98% of the route has been travelled. This accounts for routing providers that snap a destination to a nearby road.

Development builds include a **Development driving simulator** beneath the Start button. Enable it before starting navigation, adjust its speed, and choose **Simulate wrong turn** to demonstrate rerouting on a laptop. The simulator looks for a connected alternative using Geoapify driving routes. It keeps moving while the normal off-route checks trigger a reroute from its current position. A point ahead on the same road helps the provider avoid immediately reversing. If no suitable road is available, try again farther along the route. Simulator controls are omitted from production builds.

### Saved trips and history

After calculating a route, select **Save this trip** to store its origin, ordered intermediate stops, destination, distance, and estimated duration. Saving is explicit; calculating a route does not create a trip. Each save includes a confirmation key that is unique per user, so repeated or concurrent submissions of the same confirmation create one trip.

Starting navigation marks a saved trip `IN_PROGRESS` and marks its origin visited. Reaching an intermediate stop marks that stop `VISITED`. Reaching the destination marks the trip `COMPLETED` and marks its stops visited. Ending navigation before arrival marks a planned or in-progress trip `CANCELLED`. Starting navigation again on a completed or cancelled trip returns that same trip to `IN_PROGRESS` and resets its later stops to `PENDING`.

**History** lists the signed-in user's saved trips, newest first, with status, distance, duration, and visited intermediate stops. **Reopen** restores the locations, recalculates the route, and keeps the trip associated with the saved record, so the save action stays unavailable and no duplicate is created. **Delete** asks for confirmation before removing the trip and its stops.

Trip endpoints require authentication, and state-changing requests require a trusted origin:

```text
GET    /api/trips
POST   /api/trips
GET    /api/trips/:tripId
PATCH  /api/trips/:tripId
DELETE /api/trips/:tripId
```

Apply pending migrations to an existing development database without deleting its data:

```bash
npm exec -w @gosmart/api -- prisma migrate deploy
```

Unmatched `/api` routes return a JSON `404`. Malformed JSON returns a JSON `400`. Unexpected failures return a generic JSON error without stack traces or database details.

### AI Chat navigation

AI Chat accepts natural-language trip requests. OpenAI chooses native functions one step at a time. The server validates each action, keeps a per-conversation draft with stable stop IDs, and returns verified tool results to the model. Select a clarification card or type a reply. GPS and stored choices continue the same draft. The server evaluates constraints and shows alternatives for review.

Set the server-side OpenAI key and model in the root environment. The example uses `gpt-5.4-mini`. The 10-second target is advisory. Set `AI_PLANNING_TIMEOUT_MS` between 1000 and 60000 for the per-request deadline, which defaults to 60 seconds. The browser allows one additional second for transport. An optional `OPENAI_TIMEOUT_MS` can shorten individual calls. Progress appears during planning and Cancel stops the request. GPS and clarification can require separate requests. Retry a failed turn or transfer available destination text to Directions for manual selection. See the [conversational AI report](docs/AI_OVERHAUL_REPORT.md).

When a request includes a deadline, stop duration, detour limit, budget, accessibility need, fuel range, opening-hours requirement, or ranking preference, TypeScript evaluates those constraints against verified route data. The proposal can show total trip duration, estimated arrival, detour, stop durations, and constraint status. Estimated arrival times are not guarantees. A route that violates a hard constraint cannot be confirmed. If required evidence such as prices or opening hours is missing, the constraint is reported as unknown rather than assumed satisfied.

A successful plan appears on the existing map with provider distance and duration. The trip is saved only after **Confirm trip**, or after acknowledging unverified constraints when that is required. Rejecting a proposal or an AI failure leaves manual Directions available.

Conversations are stored in PostgreSQL for the signed-in user. Use **New chat** to start with an empty draft, or open the conversation title to switch, rename or delete earlier chats. Reopening a conversation restores its messages, pending choices and current proposal. An expired proposal offers **Refresh route**. Deleting a conversation keeps any trips confirmed from it. While navigation is active, chat-driven map changes wait until navigation ends. See the [conversation persistence report](docs/CONVERSATION_PERSISTENCE_REPORT.md).

Conversation requests use:

```text
GET    /api/conversations
POST   /api/conversations
GET    /api/conversations/:id
GET    /api/conversations/:id/messages?before=<position>
PATCH  /api/conversations/:id
DELETE /api/conversations/:id
POST   /api/conversations/:id/messages
POST   /api/conversations/:id/proposals/:proposalId/confirm
POST   /api/conversations/:id/proposals/:proposalId/reject
```

A message turn includes `expectedRevision` and a UUID `requestId`. A stale revision or repeated request returns `409` with `code: "conversation_conflict"`.

To verify the map manually:

1. Confirm the root `.env` contains `VITE_GEOAPIFY_MAP_API_KEY`.
2. Run `npm run dev` and sign in at `http://localhost:5173`.
3. Confirm the dashboard map loads St. John's and that pan, zoom, compass, fullscreen, and scale controls work.
4. Search for and select an origin and destination; confirm blue and red markers appear.
5. Select **Get directions** and confirm the blue route, distance, travel time, and instructions appear.
6. Add an intermediate stop, calculate again, and confirm the stop marker and multi-leg route are shown in the selected order.
7. Change a selected location and confirm the previous route disappears.
8. Calculate a route, enable the development simulator, select **Start navigation**, and confirm the position, remaining distance, ETA, and upcoming instruction update.
9. Select **Save this trip**, then enable **Simulate wrong turn** and confirm the deviation follows a road, **Route updated** appears, and movement continues along the recalculated route.
10. Continue to the intermediate stop and destination. Confirm the remaining route shrinks, the camera follows the marker, the arrow turns with movement, and **Destination reached** appears.
11. Open **History** and confirm the trip is `COMPLETED` with the intermediate stop marked visited. Reopen it and confirm it remains saved without another save action.
12. Delete the trip, cancel the confirmation once, then confirm deletion and confirm History shows **No saved trips yet.**
13. Select **My location**, respond to the browser prompt, and confirm the blue marker, accuracy circle, reverse-geocoded label, and recentering behavior.
14. Select **Choose origin**, click another map position, and confirm the marker moves without persisting the coordinates after a refresh.
15. Temporarily remove the public map variable and restart Vite to confirm the credential guidance is shown instead of a broken map.

Automated map tests replace MapLibre with an in-process mock. Place, route, GPS, live-navigation, and trip tests mock Geoapify and browser API responses where external calls would otherwise occur. They verify configuration, controls, markers, debounce behavior, provider normalization, ordered stopovers, route geometry, navigation progress, sustained off-route rerouting, simulator behavior, trip persistence, safe failures, and cleanup without contacting Geoapify. Trip API tests use the isolated test database.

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

### Frontend authentication flow

React Router provides `/login`, `/register`, and the protected `/dashboard`. The authentication context restores the session through `GET /api/auth/me` before rendering protected content. Authenticated visitors are redirected away from login and registration; expired or invalid sessions return to login. The browser owns the HTTP-only cookie—frontend code stores neither passwords nor session tokens in web storage. The light, Material-inspired component system uses GoSmart's blue branding and gives the interactive map a practical, familiar dashboard surface.

To verify in a browser:

1. Start PostgreSQL with `docker compose up -d postgres`.
2. Apply migrations with `npm exec -w @gosmart/api -- prisma migrate deploy`.
3. Start both workspaces with `npm run dev`.
4. Open `http://localhost:5173/register` and create an account.
5. Confirm the dashboard greets you and displays the St. John's map, then refresh to verify session restoration.
6. Sign out and confirm the protected dashboard redirects to login.
7. Sign in again at `http://localhost:5173/login`.

## Automated testing

Backend automated tests run against the isolated `gosmart_test` PostgreSQL database on `localhost:5433`; they never clean or mutate the development database on port 5432. Frontend tests use Testing Library with jsdom and mocked relative API responses. The root command runs both suites and prints every test name through Vitest's verbose reporter.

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

- `apps/web` — React Router interface, authentication context, MapLibre map, and Tailwind CSS pages
- `apps/api` — Express HTTP API, Geoapify place/routing adapters, and Prisma client configuration
- `packages/shared` — authentication-independent contracts shared across application boundaries
- `compose.yaml` — local PostgreSQL development infrastructure
- `docs` — architectural decisions and development documentation

See [docs/database-design.md](docs/database-design.md) for the schema and [docs/decisions.md](docs/decisions.md) for architectural decisions.
