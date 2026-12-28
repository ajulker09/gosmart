# GoSmart conversational AI overhaul

> Historical record (87e3fb6). Native function calls with session-local state. See the [archive index](README.md) for context.

27 December 2026 · `feature/conversational-ai` · baseline `ff299b2`

The API now runs one iterative agent. The original branch remains available. The former planner asked the model for a complete execution graph, validated dependencies and sometimes requested a revised graph. The new agent makes native OpenAI Responses function calls and receives the observed results before its next decision. The acknowledgement-only diagnostic path and graph implementation are gone.

## Request and state

```mermaid
flowchart LR
  User["Chat or choice"] --> Draft["Authenticated session draft"]
  Draft --> Model["OpenAI · current context"]
  Model -->|Functions| Tools["Validate, execute and update"]
  Tools -->|Results by call ID| Model
  Model -->|Question or answer| User
  Model -->|Present| Review["Verified proposal"]
  Review -->|Explicit confirmation| DB[("PostgreSQL")]
  Review -->|Reject| Draft
```

[Chat service](../../apps/api/src/ai/ai-chat.service.ts) serializes each session, works on a clone and commits a completed turn within the deadline. The [store](../../apps/api/src/ai/conversation.store.ts) retains up to 500 sessions for 30 minutes after the last write, 12 messages and 50 cache entries per session. [Draft edits](../../apps/api/src/ai/draft.ts) use stable stop IDs and preserve unedited requirements. A verified place, a requested query and a suggested candidate have distinct roles. A clarification can retain the rest of a complex trip.

[Model context](../../apps/api/src/ai/ai.service.ts) includes six recent role-labelled messages, the latest text, a compact draft, selected labels, candidates, pending question, GPS status and available route or evaluation summaries. Function calls and their outputs are paired by ID. The first turn exposes edits and questions, with trip reads when relevant. Subsequent calls expose tools for unresolved fields, route computation, evaluation and presentation as the state permits. A failed action returns an error to the model. Provider text is untrusted. The model receives neither credentials nor raw map geometry. The API uses the configured model, disables response storage and SDK retries, and logs timing and usage without conversation text.

The browser supplies GPS on request. The continuation finishes the suspended location call. An answered place card or matching typed label selects from stored candidates. A stored route alternative creates a new revision without a model call. A conflict button removes only the specified requirement and triggers fresh evaluation. The [dashboard](../../apps/web/src/pages/DashboardPage.tsx) routes preview saves back to AI Chat. [Confirmation](../../apps/api/src/ai/proposal.service.ts) checks the session, ID, revision, expiry and feasibility before the authenticated save. Unknown hard evidence requires acknowledgement. Rejection clears the preview and restores the prior saved trip where applicable.

## Tools and limits

The [agent tools](../../apps/api/src/ai/agent-tools.ts) use the existing [registry](../../apps/api/src/ai/tool-registry.ts) and Geoapify services. The server resolves IDs to coordinates and verifies current evidence before presentation.

| Functions | Inputs and result |
| --- | --- |
| `update_trip` | Atomic place edits, constraint changes and optional reorder permission. Returns the updated draft summary. |
| `get_current_location`, `get_current_time` | Empty arguments. Return an origin label or a browser request, and a clock reading with timezone. |
| `geocode_place`, `search_nearby_places`, `search_along_route` | Field ID. Return ranked provider candidates and an authorized selection when available. Along-route search samples three points by distance and routes up to three candidates. |
| `compute_route` | Optional baseline flag. Returns distance and driving time. The full route remains server-side. |
| `estimate_stop_duration` | Stop ID. Returns minutes and whether they are estimated. |
| `evaluate_constraints`, `compare_alternatives` | Empty arguments. Return feasibility, arrival, costs in time and distance, conflict evidence and assumptions. Comparison can consider other authorized stops or permitted orders. |
| `list_trips`, `get_trip` | Limit or trip UUID. Return authenticated user-owned summaries. |
| `ask_user`, `present_trip` | Question and optional field, or optional review message. End the turn with a clarification or checked proposal. |

The model cannot call `save_trip`. A request permits ten model rounds, 24 actions and 20 uncached registry calls. Failed signatures are limited to two attempts. Independent geocodes and route sample searches can run concurrently. Successful provider reads are cached for 15 minutes. GPS freshness is five minutes. The default request deadline is 60 seconds, with a one-second browser allowance. Progress, cancellation and manual Directions remain available.

[Constraint planning](../../apps/api/src/ai/constraint-planning.ts) projects the draft into the existing [engine](../../apps/api/src/ai/constraint-engine.ts). It binds visits to stable IDs, uses provider travel time, adds visit and waiting time, and checks limits with the trip timezone. A direct baseline is needed for detour checks. [Ranking](../../apps/api/src/ai/route-optimizer.ts) compares bounded alternatives. A violated hard requirement blocks saving even when the user selects a different route.

## Live browser evidence

Headless Chrome used the actual React dashboard, local Vite and Express, isolated PostgreSQL, configured `gpt-6-luna`, Geoapify and emulated GPS. The browser clock measured submission to the rendered answer including transport and UI polling. Token figures come from server diagnostics. Times exclude the person's response delay. These are individual observations across builds.

| Journey | Browser seconds | Total tokens | Observed result |
| --- | ---: | ---: | --- |
| Toronto City Hall → CN Tower | 8.166 | 3,223 | Parallel geocodes, 2.3 km, four minutes, no clarification. Rejected. |
| Mall with coffee then gas | 17.231 + 4.526 + 4.672 + 4.243 | 8,637 + 4,714 + 4,070 + 4,443 | Typed CF Toronto Eaton Centre. Selected Hailed Coffee and Petro-Canada by button. No repeated searches. 36 minutes including estimated stops. |
| Current location → nearest coffee | 14.122 | 1,400 + 5,969 | GPS continuation chose Mieluna Cafe, 201 m. |
| Museum stop, then change destination | 10.102 + 8.779 | 4,304 + 4,702 | Changed CN Tower to Casa Loma. The Royal Ontario Museum visit remained 15 minutes and the two-hour limit survived. |
| Airport within five minutes | 9.275 + 4.005 | 3,829 + 2,101 | Arrival 12:46 PM against 12:23 PM. Explicit removal of the deadline produced a feasible revision. |
| Boston City Hall → Boston Public Library | 9.376 | 3,261 | Confirm returned 201. History listed the 3.0 km trip as PLANNED. Other journeys exercised rejection and preview cleanup. |
| Along-route coffee and impossible deadline | 17.409 + 0.499 | 10,964 + 0 | Both alternatives retained a 10-minute visit. Selecting the second route updated the card without another model or provider call. |

**Trace examples**

- Clear request → `update_trip` → parallel `geocode_place` for both endpoints → `compute_route` → `evaluate_constraints` → `present_trip`. The model received the resolved endpoints and calculated route before presentation.
- “Let me pick the mall, coffee shop and gas station” → three nearby searches → `ask_user` for the mall → typed name → coffee question → button → gas question → button → route and evaluation. The final route kept the original order.
- “Compare different coffee stops and show me the earliest arrival” → corrected draft update → endpoint geocodes → `search_along_route` → route and current time → evaluation → comparison → proposal. Pilot Coffee Roasters arrived at 12:37 PM, The Brick Room Coffee at 12:38 PM. Both missed 12:28 PM. The alternative preserved the conflict.

The first baseline-only browser request returned text without a card. A later comparison lost a visit duration on a corrected function call and exposed a missing NDJSON terminator on a zero-call response. The implementation now treats a zero-stop baseline as a full route, checks stated visit durations and frames terminal events even without progress. The repeated checks above verified the fixes. Two early browser requests lost their synthetic sessions during test database cleanup. Subsequent live checks ran separately.

## Verification and limitations

The isolated suite passed **139 backend and 67 frontend tests**. Type checks, production builds and diff checks passed. The new tests exercise cancellation, failed-tool feedback, bounded attempts, session isolation, unauthorized writes, stable IDs and proposal safeguards. Obsolete graph-specific tests were replaced by action-level and conversation tests.

The 10-second response target remains unmet on slower turns. The agent can need several model requests, and GPS can span two HTTP budgets. Local memory expires and is process-specific. A model can still omit or misinterpret a requirement. The duration check covers common explicit wording. Candidate selection is bounded by provider results. A missing timezone can fall back to UTC. Prices, hours and accessibility data may be incomplete. Physical GPS, exhaustive alternative coverage and every possible typed edit remain unverified.

## Changes and commits

- `36fa524` introduced `agent-contracts.ts` and the [progress record](AI_OVERHAUL_PROGRESS.md).
- `87e3fb6` introduced `draft.ts`, `agent-tools.ts` and focused tests. It replaced the AI service, chat loop and store, adapted constraint planning, location resolution, registry, diagnostics, proposal lifecycle and client preview handling. It removed `agent-orchestrator.ts`, `execution-plan.ts`, `plan-executor.ts`, `trip-planner.ts`, `trip-intent.reducer.ts`, `clarification-policy.ts` and their obsolete tests.
- The accompanying documentation commit updates the README, implementation report, decisions and test notes.
