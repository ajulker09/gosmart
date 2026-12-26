# GoSmart implementation through Stage 13

The application combines a React dashboard, Express API and shared TypeScript contracts. The current implementation is on branch `feature/ai-integration` at code commit `4cf4505`. The [Stage 13 report](STAGE_13_PERFORMANCE_RELIABILITY_REPORT.md) records the live runs and outstanding limitations.

## Foundation and product

| Area | Implementation | Evidence |
|---|---|---|
| Workspaces | npm, strict TypeScript, Vite, Express, shared route and proposal contracts | [Scripts](../package.json), [contracts](../packages/shared/src/index.ts) |
| Persistence | PostgreSQL 17, Prisma, three migrations, user-owned trips and ordered stops, unique confirmation keys | [Schema](../apps/api/prisma/schema.prisma), [trip service](../apps/api/src/trips/trips.service.ts) |
| Authentication | Registration, login, logout, session restoration, Argon2id, hashed session tokens, HTTP-only cookies, origin checks | [Auth](../apps/api/src/auth/auth.routes.ts), [session service](../apps/api/src/auth/session.service.ts) |
| Directions | MapLibre, Geoapify autocomplete, forward and reverse geocoding, GPS or manual origin, up to eight intermediate stops, driving geometry, distance and ETA | [Dashboard](../apps/web/src/pages/DashboardPage.tsx), [routing](../apps/api/src/routes/geoapify-routing.provider.ts) |
| Navigation | Browser position watch, remaining guidance, three off-route samples, accuracy-aware threshold, rerouting cooldown, stop tracking, development simulator | [Navigation](../apps/web/src/features/navigation/useLiveNavigation.ts) |
| History | Explicit saving, status changes, reopen and recalculate, confirmed deletion | [History](../apps/web/src/features/trips/HistoryPanel.tsx) |

## Agentic planning and constraints

The server parses structured OpenAI changes, reduces them into session state, validates the model's tool plan and executes the dependency graph. The registry resolves places and computes verified routes. Application code handles ambiguity and candidate selection. A pending proposal requires authenticated confirmation with a matching revision. Infeasible proposals are blocked and unknown hard constraints require acknowledgement. The database stores confirmed trips and evaluated constraints. Chat history and candidates live in process memory. [Orchestrator](../apps/api/src/ai/agent-orchestrator.ts) · [Confirmation](../apps/api/src/ai/proposal.service.ts)

The deterministic engine evaluates arrival, stop duration, detour, available budget evidence, accessibility, fuel range and opening hours. Bounded ranking compares feasible alternatives using supported preferences. Provider evidence can be missing. The implementation has limited optimization objectives and no global optimum guarantee. [Constraint engine](../apps/api/src/ai/constraint-engine.ts) · [Optimizer](../apps/api/src/ai/route-optimizer.ts)

Stage 13 combined intent and initial planning, introduced bounded parallel reads, reused pending plans for GPS and numbered choices, added deadline enforcement and cancellation, and replaced detailed chat logging with operational metrics. The browser restores failed requests and lets users search for a destination manually. The implementation retains explicit confirmation and the existing constraint solver.

## Verification and limits

The isolated PostgreSQL suite passed 165 backend and 56 frontend tests. Type checks, production build, schema validation and isolated migration status passed. Headless Chrome exercised live OpenAI and Geoapify with emulated GPS, confirmation, History, navigation start and timeout fallback. Physical GPS and full live navigation remain unverified. Provider delays and ambiguous matches can require multiple turns. The database preference, planning-session and evaluation-event tables remain schema-only for these workflows.

For setup, follow the [README](../README.md), start PostgreSQL and deploy migrations before registration. The [decisions](decisions.md) and [testing notes](testing.md) describe the design and suite. The earlier assessment audit predates this stage.
