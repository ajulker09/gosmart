# Architectural Decisions

> Historical record (8daaccc). Chronological decisions, including superseded designs. See the [archive index](README.md) for context.

## 032 — Road-following wrong turns

The development simulator requests up to three driving routes using the direction of the upcoming bend to guide the search. It can retry once from a new position if the vehicle has moved past the junction. Search coordinates are hints for the provider. Movement uses the returned polylines. The simulator rejects disconnected legs, a mismatched position or heading, and branches without enough separation for the normal three off-route samples.

The simulator updates its position every 250 ms and checks for deviation once per second. It smooths the heading over a short section of road, limits rotation to 45 degrees per update and preserves progress along the shared approach. Once the paths diverge, the last confirmed progress stays visible until a replacement route arrives.

The reroute starts at the vehicle's current position and includes a point 110 metres ahead on the branch. Geoapify's [routing API](https://apidocs.geoapify.com/docs/routing/routing) supports `through_stop` to discourage reversing at this point. The backend combines the first two legs so the extra point never counts as a visit. The simulator checks the moving position again before adopting a response. Saved trip updates continue to use the original stop indices.

The routing API supplies paths between requested points. It gives this integration neither a complete list of legal exits at an intersection nor a starting heading parameter. Snapping, short roads, provider delays and missing alternatives can prevent a safe match. The simulator keeps its current road in that case and waits at the end of the available geometry if necessary. The forward point can increase the length of the route.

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

The dashboard began as a temporary authenticated landing page. Decision 015 adds its basemap; planning state, navigation, AI behavior, password recovery, and complete account settings remain deferred.

## 014 — Practical Material-inspired frontend foundation

**Status:** Accepted

**Decision:** Use a light interface with straight full-width app bars, white surfaces, blue primary actions, restrained corner radii, limited elevation, and familiar form patterns. Keep these choices in reusable layout, field, button, loading, and branding components.

**Rationale:** GoSmart should read as an everyday navigation utility rather than a technology landing page. A quiet surface hierarchy and conventional navigation make authentication easier to understand, while the dashboard's responsive content shell can later accommodate a map and trip controls without redesigning the global app structure. Google products and Material Design inform interaction familiarity, but GoSmart retains its own name, mark, language, and visual identity.

## 015 — MapLibre with a Geoapify basemap

**Status:** Accepted

**Decision:** Render the protected dashboard map with MapLibre GL JS and Geoapify's hosted OSM Bright style. Keep the Geoapify key in the root Vite environment, retain style-provided attribution, and isolate map lifecycle and fallback states in a reusable `MapView` component. Register MapLibre 6's ESM worker explicitly as a Vite `?worker&url` asset and exclude MapLibre from development dependency optimization.

**Rationale:** MapLibre provides the requested interactive WebGL renderer, familiar navigation controls, and explicit resource cleanup without coupling GoSmart to proprietary map UI code. OSM Bright preserves a light appearance while providing substantially more navigation context than Positron. Browser comparison against OSM Liberty in St. John's showed clearer business, civic, park, and building information with less emphasis on dense transit-stop labels. Its style document supplies the required Geoapify, OpenStreetMap, and OpenMapTiles attribution. A Vite client key is visible to browsers by design, so deployment must use provider restrictions rather than treating it as a secret. Explicit worker registration prevents Vite 7's optimizer from generating a stale `.vite/deps/maplibre-gl-worker.mjs` URL and ensures development and production use the worker emitted from the installed MapLibre version.

Search, directions, route rendering, and planning controls remain outside this stage. Decision 016 adds one-shot geolocation separately. Tests mock the renderer so normal automation does not require WebGL, a provider credential, or external network access.

## 016 — One-shot browser geolocation with manual fallback

**Status:** Accepted

**Decision:** Request location only in response to the map's **My location** action using `navigator.geolocation.getCurrentPosition()`. Render the validated position and reported accuracy in a local MapLibre GeoJSON source, then centre the map on it. Provide click-to-select manual origin as an equal fallback. Keep both GPS and manual coordinates only in the current `MapView` instance.

**Rationale:** A one-shot, user-initiated request supplies the origin needed for future planning without continuous background tracking or unnecessary retention. Permission denial, unavailable positioning, timeout, unsupported browsers, and invalid coordinate data receive safe messages and preserve the manual path. No coordinates are placed in URLs, logs, browser storage, API requests, or the database. Continuous tracking, route calculation, and persistence remain deferred.

## 017 — Server-owned place provider behind normalized contracts

**Decision:** Keep Geoapify autocomplete, forward geocoding, and reverse geocoding inside a reusable backend provider adapter. Authenticated Express endpoints validate inputs, enforce a shared per-minute rate limit, abort upstream calls after five seconds, and return provider-independent `LocationResult` contracts from the shared workspace. The frontend debounces autocomplete by 300 milliseconds and cancels superseded browser requests.

**Rationale:** The server-only `GEOAPIFY_API_KEY` is not exposed in frontend bundles, while normalized contracts prevent UI and future AI orchestration code from depending on Geoapify field names. The adapter is injected through a small `PlaceProvider` interface, allowing deterministic tests and a future provider replacement without changing consumers. GPS and manual origins use reverse geocoding only to improve their label; selecting coordinates does not persist them or start routing. Caching, directions, route calculation, and AI tool execution remain deferred.

## 018 — Ordered stopover routing behind a reusable route service

**Decision:** Calculate driving routes through an authenticated server endpoint backed by an injected `RoutingProvider` and a provider-independent `RouteService`. The API accepts origin, destination, and up to eight ordered intermediate coordinates; validates both request and Geoapify response structures with Zod; and returns normalized `MultiLineString` geometry, metre/second totals, legs, and instructions. Intermediate points use Geoapify's default stopover behavior, and their supplied order is preserved. The frontend stores route results only in component memory and invalidates them whenever any selected location or stop order changes.

**Rationale:** Keeping the API key, provider response parsing, timeout, and rate limit on the server prevents credential exposure and gives future AI orchestration a stable route-calculation service rather than direct provider access. Preserving explicit order makes user intent predictable and avoids introducing automatic optimization. A blue MapLibre line with a white casing remains legible over the existing basemap. Live navigation, background location tracking, route persistence, traffic updates, AI tool invocation, and waypoint optimization remain deferred.

## 019 — Persistent split dashboard with mounted tool tabs

**Decision:** Use a viewport-height 70/30 map-and-panel grid on desktop and a contained vertical stack on mobile. Keep route/search state in `DashboardPage`, outside both tool tabs, and keep the AI Chat and Directions panels mounted while hiding the inactive panel. The directions panel owns its own scrolling area; the map remains independently interactive. The AI Chat surface contains only disabled placeholder controls.

**Rationale:** Separating spatial context from planning controls follows familiar navigation-app patterns and gives directions enough vertical space without covering the map. Mounted tabs preserve route results, ordered stops, selected locations, and field state during tab switches. The responsive stack avoids squeezing either surface on phones. At the time of this decision, History, Settings, chat messages, and AI behavior remained visual placeholders. Decision 022 adds saved-trip history. Settings, chat messages, and AI behavior remain placeholders.

## 020 — Ephemeral browser-driven live navigation

**Status:** Accepted

**Decision:** Start continuous positioning only after the user selects **Start navigation**, using `watchPosition()` with high accuracy and stopping the watch on explicit end, permission denial, or component unmount. Project each validated sample onto the normalized route geometry to estimate route progress, remaining distance, proportional ETA, the next instruction, and completed legs. Treat three consecutive samples more than 60 metres from the route (or outside the reported accuracy radius) as sustained off-route travel. Reroute from the latest position no more than once every 20 seconds, abort in-flight work when navigation ends, and include only unvisited waypoints. Keep all samples and navigation state in memory.

**Rationale:** Browser geolocation is the only required runtime capability and the existing authenticated routing service remains the single route authority. Requiring sustained deviation avoids reacting to ordinary GPS noise, while accuracy-aware thresholds, cooldowns, and abort signals limit provider traffic. The current provider-independent contract does not include maneuver coordinates, so progress maps cumulative leg and instruction distances proportionally onto route geometry; this is suitable for Stage 5 but is not lane-level guidance. A development-only simulator follows the same state path as GPS, with adjustable speed, allowing deterministic laptop demonstrations without shipping simulator controls in production.

## 021 — Navigation camera, direction, and arrival

**Status:** Accepted

**Decision:** During navigation, draw the remaining route without fitting its bounds, and let position updates centre the camera on the moving marker. Show a directional arrow on that marker using the reported heading, or a bearing calculated from consecutive movement when heading is unavailable. Keep the previous direction when movement is too small to establish a new one. When route geometry overlaps itself, choose the nearby projection that continues from the previous progress. Detect intermediate-stop arrival from proximity or completed route legs, and detect destination arrival from proximity to the selected destination or to the end of the routed geometry after 98% of the route. The development wrong turn follows a route requested from the routing provider, and after rerouting the simulator follows the recalculated route.

**Rationale:** Repeatedly fitting the remaining route fought the camera movement that follows the marker. Road snapping can place the end of a route away from the selected place, so arrival based only on the selected coordinates could leave navigation active at the route end. Overlapping inbound and outbound roads at a stop could otherwise match an earlier segment and make the remaining route grow again. Requesting the wrong-turn path from the routing provider keeps the simulated deviation on roads.

## 022 — Explicit saved trips with idempotent confirmation

**Status:** Accepted

**Decision:** Save a calculated trip only through an explicit user action. Store ordered stops with the trip in one transaction. Give each confirmation a client-generated UUID stored as nullable `Trip.confirmationKey`, unique together with `userId`. Repeated requests with the same key return the existing trip, including when concurrent requests race on the unique constraint. Reopening a trip from History keeps that saved association. Allow completed and cancelled trips to return to `IN_PROGRESS` when navigation restarts, and reset later stop statuses for the new attempt. Persist visited intermediate stops while a trip is in progress. Require confirmation in the History panel before deletion. Scope every trip read, update, and deletion to the authenticated owner.

**Rationale:** Explicit saving avoids storing routes the user only inspected. The unique confirmation key prevents duplicate records from retries and concurrent submissions without adding a separate idempotency service. Restarting the same saved trip avoids creating another history entry. The existing stop status values support recording intermediate-stop progress. Confirmation before deletion protects saved history from accidental removal.

## 023 — Safe JSON API errors

**Status:** Accepted

**Decision:** Return JSON errors for unmatched `/api` routes, malformed or oversized request bodies, and unhandled failures. Return a generic message for unexpected errors and log only a fixed failure description. Catch failures in the trip-list handler and return a generic unavailable response.

**Rationale:** Express otherwise returns HTML error pages that can include stack traces, source paths, and database details. Consistent JSON responses keep internal implementation details out of client responses.

## 024 — Stateless OpenAI chat acknowledgements

**Status:** Accepted

**Decision:** Send each authenticated AI Chat submission as an independent request from Express to OpenAI's Responses API. Configure the API key, model, and provider timeout through server-only environment variables. Keep only the messages currently rendered by the mounted frontend panel; do not send prior messages to the model or persist them. Log message content and model output only in local development.

**Rationale:** A stateless acknowledgement proves the complete frontend-to-model communication path without prematurely adding intent extraction, memory, persistence, tools, agents, or route planning. Server ownership keeps credentials out of browser code, while bounded inputs, trusted-origin checks, explicit timeouts, safe errors, and development-only content logging keep the initial integration narrow and predictable.

## 025 — Structured intent changes with bounded session memory

**Status:** Accepted

**Decision:** Use OpenAI Structured Outputs with a strict Zod schema to extract explicit trip-intent changes and a concise assistant response. Apply those changes through a deterministic reducer rather than accepting a model-authored replacement state. Keep at most six user/assistant turns and one structured trip intent in memory per authentication session, expire idle entries after 30 minutes, cap the process at 500 sessions, and serialize concurrent messages within each session. Do not use the existing `PlanningSession` database model in this stage.

**Rationale:** A change-set schema makes additions, removals, replacements, and constraint updates explicit while application code remains responsible for preserving established state. Authentication-session keys prevent context from crossing user sessions. Bounded process memory meets the current non-persistence requirement and avoids introducing cleanup jobs or database lifecycle rules before they are requested. Process restarts intentionally clear all conversation context; database persistence remains deferred.

## 026 — Allowlisted agent tools and application-owned confirmation

**Status:** Superseded in part by decision 028

**Decision:** Expose only named, Zod-validated GoSmart services through a server-side tool registry. Let OpenAI request read-only planning tools through the Responses API, but keep execution, authorization, timeouts, call limits, repeated-failure detection, and result validation in TypeScript. Store one expiring proposal in authentication-session memory. Exclude `save_trip` from model-visible tools and permit it only from the authenticated confirmation endpoint with a matching proposal identifier and revision.

**Rationale:** Function calling lets the model adapt a plan to verified provider results without granting it network, database, or code-execution authority. Recomputing the final route and resolving selected provider IDs in application code prevents fabricated proposal data. Database uniqueness on `(userId, confirmationKey)` makes repeated confirmations idempotent, while session ownership, expiry, and revision checks reject unauthorized or stale writes.

## 027 — Deterministic conversational planning with stored location candidates

**Status:** Superseded in part by decision 028

**Decision:** Keep OpenAI Structured Outputs for intent extraction, then resolve locations, reuse stored candidates, request browser geolocation, search nearby or along a route, and calculate proposals in bounded TypeScript services. Store pending clarification, verified candidates, selected coordinates, current-location status, and a short tool cache in the existing authentication-session conversation store. Ask the frontend for GPS only when the origin is missing or explicitly refers to the user's position, resume the same pending message after coordinates arrive, and never geocode phrases that mean current location. Rank geocoding candidates by administrative city, country, proximity, and query coverage rather than by a place name that merely contains a city token. Retry with local city and country context when the first provider results miss that geography. Select a stored candidate directly when the user answers a clarification. Match later stop changes against both the original query and the resolved place name, then remap remaining verified waypoints by query so unchanged stops keep their coordinates. When a clarification answer selects a stored candidate, keep the original location query even if the model rewrites that field to the candidate address. Rank named places with the counterpart city when the user names one, rather than an unrelated previous GPS city. Discard provider results that share no words with a specific multi-word query instead of treating leftover nearby cities as matches. Ask for confirmation when the only match adds unmatched words to the requested place name, such as a park whose name merely contains the requested building. Recover from a repeated clarification by choosing the top verified candidate and disclosing that choice. Keep confirmation, persistence, session isolation, and manual Directions unchanged. The map's My Location control and AI Chat share the same one-shot browser geolocation helper.

**Rationale:** The earlier loop re-geocoded every turn and treated each message as a new plan, so candidate answers produced the same ambiguity questions. An LLM tool-calling loop also spent its bounded rounds on routine geocoding and along-route search. Deterministic planning reuses verified coordinates, keeps execution within the existing call and time limits, and leaves the model responsible for interpreting language rather than executing the plan.

## 028 — Hybrid LLM execution plans with application-owned validation

**Status:** Accepted

**Decision:** After structured intent extraction, ask OpenAI for a second schema-constrained execution plan. The plan names allowlisted tools, step order, and dependencies. TypeScript validates the plan, fills coordinates only from verified locations or GPS, executes the steps, and evaluates results. Failed tools, invalid plans, and incomplete results are returned to the model as structured feedback so it can generate a revised plan, within two replans and the existing tool-call bound. Ranking, stored-candidate selection, current-location handling, proposal construction, confirmation, and persistence remain application services. The earlier deterministic planner is retained as those execution services and as a regression harness; production orchestration no longer uses it to choose tool order. The chat client timeout is 45 seconds so intent extraction, planning, optional replanning, and provider calls can finish.

**Rationale:** A deterministic planner made tool order reliable, but it also meant the model never directed execution. A schema-constrained plan restores genuine LLM control while keeping authorization, coordinate trust, confirmation, and failure bounds in TypeScript.

## 029 — Context-aware clarification before destination selection

**Status:** Accepted

**Decision:** Extend structured intent extraction so the model classifies each location as explicit, ambiguous, an unspecified preference, delegated, a selection criterion, or a clarification response. Execution plans now also declare whether clarification is required and whether selection authority is to ask the user or proceed. TypeScript stores verified candidates, ranks them, and blocks a route proposal while a destination or stop preference remains unresolved. Nearby category search uses Places API categories when available, otherwise biased autocomplete, and keeps results inside the local radius. A generic category is not treated as permission to pick any match. The assistant proceeds when the user names a specific place, delegates the choice, supplies a usable criterion such as nearest, fastest, or along the route, or answers with a stored candidate. Stored verified candidates are reused so a clarification answer does not geocode the same place again. Repeated unanswered questions stay unresolved instead of silently selecting a candidate.

**Rationale:** After hybrid planning, the assistant often chose a nearby category destination without asking. Earlier deterministic recovery also asked too often, then auto-selected after a repeated question. Semantic classification plus application-side enforcement keeps the model responsible for recognizing ambiguity while TypeScript remains responsible for verified options, ranking, and refusing unauthorized selection.

## 030 — Deterministic constraint evaluation after LLM-directed planning

**Status:** Accepted

**Decision:** Extend structured intent extraction so the model records hard constraints and soft preferences, including numeric values only when the user stated them. Keep TypeScript responsible for parsing remaining wording, calculating trip duration and arrival, measuring detours against a verified baseline route, evaluating each constraint, and ranking a bounded set of alternatives. After a verified route exists, TypeScript always evaluates constraints even if the execution plan omitted `evaluate_constraints` or `compare_alternatives`. If an `estimate_stop_duration` step omits a place name or category, TypeScript fills those values from the current trip stop rather than discarding an otherwise valid plan. The model may include those allowlisted markers and may replan after structured conflict feedback, but it never calculates travel times, costs, or constraint satisfaction. Category-targeted accessibility and opening-hours requirements apply to the resolved stop when the stored name differs from the user's category wording. A violated hard constraint cannot be confirmed. An unknown hard constraint requires explicit acknowledgement. Search stays bounded: at most three along-route candidates, at most four evaluated alternatives, and waypoint permutations only when the user permits reordering and there are at most three stops, otherwise adjacent swaps. Planning may use 20 tool calls and 50 seconds; the chat client waits 75 seconds. Confirmed trips store the deadline and evaluated constraint JSON in the existing `Trip` columns. No schema migration is required. Timezone conversion uses `moment-timezone` with bundled IANA data, because the Node 25 runtime in this environment still ships tzdata 2025b and would mis-handle British Columbia's 2026 permanent Pacific offset.

**Rationale:** Constraint solving needs the model to interpret language and TypeScript to do the arithmetic. Bounded alternative search keeps live planning practical without claiming a globally optimal route. Honest `unknown` results prevent missing prices, accessibility metadata, or opening hours from being treated as satisfied. Current IANA offsets are required so a stated local deadline is not evaluated against a stale UTC conversion.

## 031 — Combined intent and execution plan with a shared chat budget

Stage 13.1 supersedes the timing and interaction policy below. A 10-second target now measures responsiveness. The configurable planning deadline defaults to 60 seconds. The browser opts into newline-delimited JSON for actual phase changes and a terminal result. Session-scoped choice IDs allow verified selections without repeating model or provider calls. Explicit confirmation remains a separate operation. Historical measurements are available in the Stage 13 report at commit `ff299b2`.

Accepted for Stage 13. This supersedes the timing and initial model-call decisions in 028 and 030. One structured response supplies changes and a compact plan. The reducer and plan validator run before execution. The model still chooses tools, dependencies and order. A failed or incomplete plan can trigger two revised plans. GPS and numbered candidate replies reuse pending state. The model receives two recent messages and selected location summaries. The prompt version is explicit.

The Boston baseline spent 5.72 seconds in two model calls and 7.15 seconds on sequential geocodes. The combined call and independent geocoding reduced the first clarification to 4.27 seconds in one later run. Parallel reads use a shared snapshot and merge in plan order. A dependent step waits for a successful prerequisite. The trade-off is that concurrent geocodes lack proximity from another result in the same batch.

The 9.8-second budget starts after authentication and request validation. It covers queueing, model calls, tools, evaluation and response preparation. The browser allows 10 seconds per fetch. Disconnect and deadline abort upstream work. A bounded checkpoint preserves validated intent and completed results before expiry. The server checks the budget before state writes. A fresh request is necessary for continuation. The application gives a clarification, a location request, a proposal or an actionable fallback without background planning.

The server limits chat to 20 requests per user and 60 per IP per minute, one active request per user and eight per process. Development diagnostics use an explicit performance field list. The model receives trip context and provider labels for reasoning. Logs exclude those fields. The same-process cache and rate limits suit the current single-process deployment. See the [current agent report](AI_OVERHAUL_REPORT.md) for the subsequent architecture.

## 032 — Proposal previews are reversible on the dashboard

**Status:** Accepted

**Decision:** The dashboard treats an AI proposal as a temporary preview. When the first proposal appears, it records the previously displayed saved trip, if any. Replacement proposals keep that record. Discarding the preview restores the saved trip or clears the route. Rejection clears the preview immediately and releases the server proposal in the background before the next chat request. Cancelling an in-progress planning request also discards a pending proposal, because the server may already have replaced it. The chat remembers settled proposal revisions and ignores late or repeated responses for them.

**Rationale:** The preview previously overwrote the displayed trip and stayed on the map after rejection. Keeping this lifecycle in the browser fixes the stale state without changing the planning architecture.

## 033 — Native conversational actions

The conversational agent supersedes the graph-based planning decision in 031. Each model response requests native functions, asks for clarification, presents a verified proposal or answers conversationally. The next response sees the actual tool results and current session draft. Stable stop IDs bind verification and visit durations through edits.

The server validates changes, chooses coordinates from verified state and applies the existing constraint engine. A session-local draft and bounded cache allow continuation. A restart can lose pending work. The agent may take several calls, so the ten-second target remains advisory. Confirmation stays separate from model authorization. See the [overhaul report](AI_OVERHAUL_REPORT.md).

## 034 — Persistent per-conversation AI state

**Status:** Accepted

**Decision:** Store each AI conversation in PostgreSQL under its owner. `ConversationMessage` keeps the full visible history and `ConversationState` keeps the existing agent state as JSONB. The model still receives only recent messages and a compact draft. Every turn commits messages and state in one transaction guarded by a revision number and a unique request ID. `/api/conversations` replaces the session-scoped `/api/ai` routes. Confirmed trips remain independent `Trip` rows referenced by ID.

Device GPS readings are not stored as current location. Route evidence and proposals keep their 15-minute lifetime, and clock-time requirements are resolved from the moment they were set. Cancelling a turn now leaves the stored proposal in place, which supersedes that part of 032. Switching conversations cancels an in-flight turn. Map changes from chat wait while navigation is active.

**Rationale:** Reusing the existing database and agent state gives durable, isolated conversations without a second store or a change to the planning loop. The trade-off is one snapshot read and one transactional write per turn, and users must delete conversations they no longer want retained.

## 035 — Conversation-scoped GPS and bounded geographic suitability

**Status:** Accepted; supersedes the GPS-retention sentence in decision 034

**Decision:** Retain an authorized GPS coordinate in its owning conversation and reuse it for at most five minutes. Asking in chat records consent intent but never substitutes for browser permission. A missing or stale reading requires the exact chat question “Can I use your current location?”; only an affirmative reply initiates the browser API. Explicit origins always override GPS, and a failed browser request falls back to a starting address.

Ground nearby results in a verified origin or route point. Expand searches through 5 km, 20 km and 50 km radii, enforce the selected radius after every provider fallback, and permit a farther result only when the user explicitly names its geography. Compare routes containing ordinary local stops with the provider-derived direct route and invalidate extreme detours. Do not apply the local-trip guard to an explicitly located stop or an already long-distance base journey.

**Rationale:** Provider proximity is a ranking hint rather than a boundary, so biased global results can still select a namesake thousands of kilometres away. Explicit distance filters and route comparisons separate mathematical constraint feasibility from practical geographic suitability. Conversation-scoped GPS avoids repeated prompts while preserving freshness and browser-controlled permission.

## 036 — Completing navigation requests

**Decision:** Treat navigation requests as route planning. If the model returns text or asks a redundant question after verifying the destination, the server can resolve the GPS origin, calculate the route and evaluate constraints through the existing tools. Reuse a valid proposal when possible. A rejected edit or an unresolved replacement blocks presentation. Active guidance starts separately in the dashboard.

**Rationale:** A live request to start navigation returned text with zero calls and cleared a valid preview. Checking the draft before ending the turn protects the route while preserving the model's role in interpreting requests and resolving ambiguity.

## 037 — Local search and multi-stop planning

**Decision:** Check each nearby result against the requested circle before ranking, including cached results. Build an along-route search from verified endpoints and resolved stops. Compare the candidate with that journey before selecting it. Recheck the complete trip and alternatives against the direct route. Use provider timezone metadata from the origin when both endpoints lack a timezone.

**Rationale:** A proximity bias can return distant places. Requiring every other stop to be resolved before searching creates a circular dependency. Using the verified portion of the journey lets the planner resolve each stop in order while retaining the final order and user constraints.
