# GoSmart implementation with conversational AI

> Historical record (8daaccc). Latest application checks and the earlier implementation history. See the [archive index](README.md) for context.

The application combines a React dashboard, Express API and shared TypeScript contracts. The conversational agent is on branch `feature/conversational-ai` at code commit `87e3fb6`. The [overhaul report](AI_OVERHAUL_REPORT.md) records the live runs and limitations. Persistent conversations were added on `feature/conversation-persistence` and are described in the [persistence report](CONVERSATION_PERSISTENCE_REPORT.md).

## Foundation and product

| Area | Implementation | Evidence |
|---|---|---|
| Workspaces | npm, strict TypeScript, Vite, Express, shared route and proposal contracts | [Scripts](../../package.json), [contracts](../../packages/shared/src/index.ts) |
| Persistence | PostgreSQL 17, Prisma, four migrations, user-owned conversations and trips and ordered stops, unique confirmation keys | [Schema](../../apps/api/prisma/schema.prisma), [trip service](../../apps/api/src/trips/trips.service.ts) |
| Authentication | Registration, login, logout, session restoration, Argon2id, hashed session tokens, HTTP-only cookies, origin checks | [Auth](../../apps/api/src/auth/auth.routes.ts), [session service](../../apps/api/src/auth/session.service.ts) |
| Directions | MapLibre, Geoapify autocomplete, forward and reverse geocoding, GPS or manual origin, up to eight intermediate stops, driving geometry, distance and ETA | [Dashboard](../../apps/web/src/pages/DashboardPage.tsx), [routing](../../apps/api/src/routes/geoapify-routing.provider.ts) |
| Navigation | Browser position watch, remaining guidance, three off-route samples, accuracy-aware threshold, rerouting cooldown, stop tracking, development simulator | [Navigation](../../apps/web/src/features/navigation/useLiveNavigation.ts) |
| History | Explicit saving, status changes, reopen and recalculate, confirmed deletion | [History](../../apps/web/src/features/trips/HistoryPanel.tsx) |

## Agentic planning and constraints

The OpenAI Responses API selects native functions iteratively. The backend validates edits to a per-conversation draft, resolves verified locations and returns actual tool evidence to the model. Stop IDs survive reordering. The agent can ask a question, inspect alternatives or present a verified route. Only a matching authenticated proposal revision can be confirmed. Infeasible trips are blocked and unknown hard constraints require acknowledgement. [Chat service](../../apps/api/src/ai/ai-chat.service.ts) · [Confirmation](../../apps/api/src/ai/proposal.service.ts)

The deterministic engine evaluates arrival, stop duration, detour, available budget evidence, accessibility, fuel range and opening hours. Bounded ranking compares feasible alternatives using supported preferences. Provider evidence can be missing. The implementation has limited optimization objectives and no global optimum guarantee. [Constraint engine](../../apps/api/src/ai/constraint-engine.ts) · [Optimizer](../../apps/api/src/ai/route-optimizer.ts)

The agent uses compact role-labelled history, a current draft summary and state-specific tools. The browser supports GPS continuation, cancellation, interactive choices, preview cleanup and manual Directions. The temporary acknowledgement mode and former graph planner have been removed.

## Interface polish and proposal cleanup

The dashboard uses a shared set of button, field, card and loading styles with a system font stack. The map and planning panel sit in bordered, rounded frames with a small surrounding gap. The AI chat shows selectable options as cards, presents each proposal as an itinerary with trip metrics and status-labelled constraints, and keeps the confirm and reject actions above the message input. Active navigation also shows a compact guidance overlay on the map. [Styles](../../apps/web/src/index.css) · [Proposal card](../../apps/web/src/components/dashboard/TripProposalCard.tsx)

Rejecting a proposal or receiving a later response without a proposal removes its route, markers, summary and constraint results. If a saved trip was displayed before that proposal, the dashboard restores it. Replacement proposals keep that original saved trip. Manual edits and reopened history trips dismiss a pending proposal. Late responses from cancelled requests and repeated copies of settled proposals are ignored. [Dashboard](../../apps/web/src/pages/DashboardPage.tsx) · [Chat](../../apps/web/src/components/dashboard/AiChatPanel.tsx) · [Tests](../../apps/web/src/test/proposal-cleanup.test.tsx)

## Persistent conversations

Each AI chat is a user-owned `Conversation` with ordered messages and a versioned JSONB agent state. A turn loads that state, runs the existing agent on a working copy and commits the new messages and state together. The AI Chat tab lists, creates, renames and deletes conversations. [Routes](../../apps/api/src/conversations/conversations.routes.ts) · [Store](../../apps/api/src/ai/conversation.store.ts) · [Chat panel](../../apps/web/src/components/dashboard/AiChatPanel.tsx)

## Conversational reliability refinements

Current-location planning now reuses a fresh conversation-scoped GPS reading. Without one, chat asks “Can I use your current location?” and only an affirmative reply starts the browser permission request; browser denial or failure produces a starting-address question. Named origins continue to take precedence over GPS.

Nearby place resolution now biases named geocoding with the verified origin, retries named businesses through bounded local search, expands the radius from 5 km to 20 km and then 50 km, and rejects results outside that boundary unless the user explicitly named their geography. Provider-derived routes with waypoints are compared with the direct journey. Extreme detours on otherwise local trips are invalidated instead of being presented as feasible proposals; explicitly located stops and genuinely long-distance journeys remain supported.

Draft edits preserve stable stop IDs and unrelated requirements while immediately invalidating selected replacements, route evidence, alternatives and map proposals. A stored pending field lets one affirmative reply authorize the exact draft edit that was just questioned. Confirmation remains mandatory only for persistence and consequential changes to confirmed trips.

Focused regressions cover fresh and consented GPS, named business fallback in St. John's, distant-branch exclusion, a pharmacy search in Sydney, affirmative waypoint replacement, stale proposal cleanup and rejection of a 6,418 km local-stop detour. The complete automated results are recorded below.

## Navigation reliability and live verification

The native function loop now checks the draft before accepting a terminal reply. It can finish missing GPS, search, routing and evaluation steps through the existing tools. A rejected edit blocks presentation. Local searches require a verified anchor and apply the active radius to cached and fresh results. Named business fallbacks use a circle filter, and category searches use Places. Along-route searches use the verified endpoints and resolved stops so two unresolved stops can be planned in sequence. Candidate routes are compared with the journey before the stop is added.

The live trace exposed three additional issues. The model supplied zero-minute visits, the deadline parser missed “within 45 minutes,” and the model included proximity instructions in search names. The draft now omits unsupported zero durations, the parser recognizes relative deadlines and the search uses the place name. Missing timezone metadata can be recovered from the verified origin.

Chrome checks used synthetic accounts, emulated GPS, live OpenAI and Geoapify, and isolated PostgreSQL. These are observations from individual runs during development.

| Request | Observed outcome |
|---|---|
| Mall, coffee, fuel, 45-minute deadline | The initial run repeated a selection question and displayed zero-minute visits and an unknown deadline. The corrected run showed 6.3 km via Jumping Bean Coffee and Irving, 39 minutes including estimated visits of 20 and 10 minutes, and a met deadline. |
| Replace coffee with nearest Tim Hortons | The local branch on Harvey Road replaced the coffee stop without another confirmation. The fuel stop remained. The estimated 50-minute trip missed the deadline and confirmation was blocked. |
| Replace the chain with an unmapped name | The browser asked for a better address and cleared the proposal. A regression test checks the unresolved stop ID and cleared route evidence. |
| Start navigation with a verified destination | The earlier live trace reproduced the refusal with zero function calls. The corrected run retained the 4.2 km proposal. |
| Clear destination with GPS | The browser asked for consent, acquired coordinates and displayed the mall route. The Rooms then produced a 1.5 km route using the same GPS. |
| Nearest pharmacy in Sydney | The 1.1 km route to Chemist Warehouse initially displayed UTC. After the timezone lookup it displayed 10:25 AM in Australia/Sydney. |

The live searches returned local results. The international and out-of-province suggestions, repeated replacement confirmations and stale preview after a failed search did not recur in these runs. Controlled tests exercise remote provider and cached results, unanchored lookups, rejected edits, and failed replacement cleanup.

## Verification and limits

The current suite passes 168 backend and 79 frontend tests. Type checking and the production build pass. The persistence report covers the six conversation journeys.

At the conversational AI stage:

The isolated suite passed 139 backend and 67 frontend tests. Type checks and production builds passed. Headless Chrome used live OpenAI and Geoapify with synthetic accounts and emulated GPS. The six representative journeys included candidate selection, preserved stop duration and time limits after an edit, deadline conflict removal, confirmation, History and rejection. An additional along-route comparison returned two evaluated arrivals and retained the conflict after alternative selection.

The 10-second target was exceeded on several turns. A 60-second configurable request deadline allows longer work. Physical GPS and exhaustive provider coverage remain unverified. The database preference, planning-session and evaluation-event tables remain schema-only for these workflows.

For setup, follow the README (`README.md`), start PostgreSQL and deploy migrations before registration. The [decisions](decisions.md) and [testing notes](testing.md) describe the design and suite. The earlier assessment audit predates this stage.
