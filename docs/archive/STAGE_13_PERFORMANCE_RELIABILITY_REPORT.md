# Stage 13 — AI performance, reliability and live verification

> Historical record (82e671a). Earlier planner, controlled failures and timing comparisons. See the [archive index](README.md) for context.

## Stage 13.1 — December 27, 2026

Code commit `c41ee8a` supersedes the deadline and clarification behavior documented in the historical Stage 13 sections below. Headless Chrome ran against local Vite and Express with an isolated migrated PostgreSQL database, synthetic accounts, emulated Toronto GPS, live OpenAI and live Geoapify. The configured model was `gpt-6-luna` with default reasoning. Stage 13 benchmark scripts explicitly overrode the model to `gpt-5.4-mini`. The example environment still recommends mini. The local model and credentials were retained.

### Reproduction and timing

On the original implementation the London request spent 5.664 seconds in the model and completed four geocodes before HTTP 504 at 9.830 seconds. Chrome recorded 10.034 seconds. A subsequent mall request returned 504 at 9.815 seconds with no completed model or tool trace. The old queue awaited the underlying task even after its budget expired. The new queue releases on the bounded result and checks cancellation before writing state.

The 10-second soft target is recorded as `exceededTarget`. The hard limit is configurable through `AI_PLANNING_TIMEOUT_MS` from 1,000 to 60,000 ms, default 60,000. The browser reads the server limit with a one-second transport allowance. The model ceiling defaults to 60 seconds and remains bounded by the shared budget. Provider limits, retry bounds and rate limits remain in effect. A client can still use ordinary JSON. The browser requests newline-delimited JSON and receives actual phase transitions followed by a terminal status and body. After streaming begins the HTTP status stays 200 and the terminal event carries errors. Cancel and disconnect abort work. Progress is measured separately from task completion.

| Live browser workload | Observed result |
|---|---|
| London, Downing Street to Tower Bridge via Westminster Abbey then St Paul’s Cathedral | 18.938 s server, 19.010 s browser. One geocode timeout, one replan, correct ordered stops, 7.1 km. Chrome showed understanding, searching, replanning and routing. |
| Toronto mall and gas | Initial GPS request 8.181 s, continuation 1.519 s, mall button 0.535 s, gas button 0.532 s. The two selections used zero model calls and produced a 2.2 km proposal. |
| Toronto nearest coffee | 3.398 s plus 1.842 s GPS continuation, 5.408 s browser total. Nearby search and a 201 m route. |
| Toronto mall and gas, typed name then button | 10.634 s initial request and 1.422 s GPS continuation. Typing the displayed mall name took 0.509 s and the station button 0.352 s. No extra model calls or repeated searches. |
| Boston City Hall to Boston Public Library with coffee along the way | Successful runs at 9.570 and 13.991 s. Baseline, three searches, three candidate routes and a cached final route. Selecting an alternative took 3 ms server time with no model or provider calls. Both displayed the same business name, so the final card includes the address. |
| Downtown Toronto to Pearson Airport via gas, pharmacy and coffee in 20 minutes | One request failed validation after two revisions at 35.065 s. A more explicit ordered request took 13.392 s to clarify the airport and 11.564 s after selection. The proposal showed 31.1 km, 28 minutes driving and 60 minutes of stops. Only the deadline conflicted. |

A separate Boston attempt failed plan validation in 18.844 seconds. A development reload interrupted a typed reply, and the API recorded cancellation. The subsequent typed-name run succeeded. These observations are individual trials across incremental builds. The assessment's 10-second response target remains unmet on slower turns. A progress event does not count as a completed answer.

### Interaction and correctness

The server stores opaque choice IDs with the current authenticated conversation. Cards display provider labels and descriptions, delegation, closest when distances are available, alternative routes and explicit removal of supported conflicting limits. A selected option resumes verified state. Stale IDs return 409. The browser disables earlier cards and blocks simultaneous submissions. A route selection creates a new proposal revision. A conflict action requires an explicit click and reevaluation. Changes and alternatives still require confirmation before persistence. Unstructured questions and conflicts without an actionable option retain typed replies.

The landmark filter now considers distinctive query words separately from locality. Unique waypoint queries can correct a misplaced index. The validator checks dependency order and requires resolved endpoints and stops before final routing. The engine compares verified stop IDs when available, avoiding false conflicts from category labels. Ambiguous names can still require clarification. The model may produce invalid plans and provider data can be incomplete. Physical GPS and every conflict action remain unverified in Chrome.

The full suite passed 169 backend and 57 frontend tests. Type checks, production builds and Git diff checks passed. Existing Vite bundle warnings remain. The browser runs used the configured model and did not alter the local environment.

**2026-12-26 · feature/ai-integration · implementation 4cf4505 · baseline daec724**

## Executive summary

The combined OpenAI response successfully directed real Geoapify calls. The Boston named trip reached a clarification in 4.265 seconds and a proposal after another 0.883 seconds. Toronto GPS planning took 3.346 seconds over two requests. A controlled routing failure recovered through a real revised OpenAI plan. Chrome exercised confirmation, PostgreSQL history and navigation start.

**Stage 13 remains incomplete against the full completion criteria.** The 9.8-second server budget and 10-second browser timeout worked in the controlled stall. Live success varied with geocoding and model output. Several journeys needed multiple turns. The Auckland route timed out, and a London candidate selection returned a different landmark from the one requested. The original assessment PDF was unavailable. This review uses the supplied brief and the [previous audit](ASSESSMENT_COMPLIANCE_AUDIT.md).

## Baseline and root causes

The audit recorded a 30.374-second fallback after successful extraction and zero tool traces. The old service caught orchestration exceptions and returned a generic message. The precise exception cannot be recovered. The 15-second model ceiling, 50-second tool-start check and 75-second browser timeout permitted that delay. The SDK already had zero automatic retries.

New baseline probes ran the unmodified service directly with the configured `gpt-6-luna`, default reasoning and real providers. Timings use monotonic elapsed milliseconds. The probes instrumented model methods and read tool traces. They excluded HTTP, browser and human interaction.

| Input | Model stages in ms | Tool evidence | Result |
|---|---|---|---|
| Boston A | 2,860 extraction + 2,863 plan | 4,309 + 2,840 sequential geocodes | Clarification at 12,878 ms |
| Toronto C | 5,780 extraction + 3,462 plan on GPS continuation | Search 309, route 323, remaining continuation overhead 1,183 | GPS request then proposal in 11,057 ms |
| London D | 3,380 extraction + 4,321 initial plan + 5,374 and 5,017 replans | 5,002 timeout and 4,837 successful geocode | Clarification at 27,936 ms |

The Boston trace attributes 55% of elapsed time to geocoding. London spent 18.09 seconds in model calls and 9.84 seconds in tools. Repeated state, long prompts and nullable step fields increased token volume. The old geocoder often requested autocomplete after successful forward geocoding. GPS resumed extraction state but still generated another plan. These costs varied by workload.

## Model and schema decision

Two matched model-only prompts compared default reasoning on the combined prototype. Each cell is one observation.

| Input | GPT-5.4 mini | Configured Luna |
|---|---:|---:|
| Mall and gas | 2,225 ms, 1,724 input / 298 output | 9,369 ms, 1,724 / 1,264 |
| Boston to Providence via Newport by 5 pm | 3,052 ms, 1,731 / 547 | 3,979 ms, 1,731 / 690 |

Both classified ambiguity and extracted the deadline. Mini initially misplaced a waypoint index. The prompts evolved through versions 13.1–13.3 to clarify indexing, explicit origins, nearest selection and category search. The final Boston and GPS probes used mini with explicit `none`. Default mini reasoning also produced working routes. This small sample supports the example configuration, with limited evidence for the best effort setting. The local environment retains its original model. Set `OPENAI_MODEL=gpt-5.4-mini` to reproduce the tested configuration. The optional effort setting depends on model support.

[OpenAI model documentation](https://developers.openai.com/api/docs/models/gpt-5.4-mini) lists structured outputs, default none reasoning and standard prices of $0.75 input and $4.50 output per million tokens. Cost estimates use uncached text pricing and exclude maps, taxes, discounts and unreported failed-call usage.

The [model service](../../apps/api/src/ai/ai.service.ts) sends versioned instructions, current trip, compact candidate summaries, up to two recent messages truncated to 300 characters each and the newest request. It uses Responses structured parsing, `store: false`, zero SDK retries and a 2,500-token cap. The combined schema omits redundant preference changes and issue lists. Constraint changes feed the existing reducer. Compact steps carry IDs, dependencies, tool, field, query, waypoint index, proximity source and waypoint inclusion. Expansion supplies neutral defaults and validates the existing plan format. A separate planning call remains available for missing plans and real recovery. The model retains control of tool selection and execution order. Deterministic code owns coordinates, arithmetic and write authority.

## Request lifecycle

```mermaid
flowchart TD
  A[Authenticated chat] --> B[Rate and concurrency checks]
  B --> C[9.8 second budget]
  C --> D{Stored continuation?}
  D -->|GPS or numbered choice| E[Resume intent and pending plan]
  D -->|New turn| F[OpenAI structured changes and plan]
  F --> G[Reduce and validate trip]
  E --> H[Validate plan and dependencies]
  G --> H
  H --> I[Execute allowlisted reads]
  I --> J[Evaluate verified routes and constraints]
  J --> K[Return proposal]
  K --> L[Explicit authenticated confirmation]
  L --> M[Idempotent PostgreSQL save]
  I --> N[Clarification or recovery]
  G --> O[Request GPS when needed]
```

The [budget](../../apps/api/src/ai/budget.ts) starts after authentication, rate checks and input validation. It covers the per-session queue, model calls, tool execution, evaluation and response preparation. The remaining-time check reserves at least 1,000 ms to start a model call and 250 ms for a tool. The API races the turn against cancellation, checks before committing state and propagates the signal through OpenAI and Geoapify. Provider-specific abort ceilings still apply. The browser uses a 10-second fetch timeout and aborts on unmount. Browser permission time and subsequent requests have separate budgets. Event-loop delay, authentication and network transit can affect client-observed time.

```mermaid
flowchart TD
  A[Validated plan] --> B[Execute and checkpoint verified results]
  B --> C{Outcome}
  C -->|Ambiguity| D[Ask and retain candidates]
  C -->|Route| E[Evaluate and show proposal or conflict]
  C -->|Failure| F{Budget and retry allowance}
  F -->|Available| G[Send failure and verified state to OpenAI]
  G --> A
  F -->|Exhausted| H[Actionable fallback]
  B -->|Deadline| I[Abort and return 504]
  B -->|Disconnect| J[Abort and suppress late writes]
  I --> K[Retry or search in Directions]
  H --> K
```

## Execution, cache and recovery

The executor (`apps/api/src/ai/plan-executor.ts`) batches up to three independent geocodes for distinct fields and merges results in plan order. Dependent steps wait. Along-route samples and candidate route comparisons each run in groups of up to three. The final route must include required waypoints. The orchestrator (`apps/api/src/ai/agent-orchestrator.ts`) validates each revision and carries verified locations forward. Planning permits two replans, four model calls and 20 new registry calls per request. Two identical failures stop recovery. A registry call can involve multiple provider requests.

The [chat service](../../apps/api/src/ai/ai-chat.service.ts) checkpoints validated intent, resolved locations and successful tool results before expiry. The session store keeps up to 50 tool entries and 12 messages for 30 minutes of inactivity. Cached results use tool and argument signatures. Changed locations or constraints invalidate route entries. New trips clear the tool cache. GPS and numbered responses can skip extraction. An incomplete plan still needs model reasoning. Successful tool reuse and stored-field reuse are separate measurements.

The HTTP router (`apps/api/src/ai/ai.routes.ts`) limits chat to 20 requests per user and 60 per IP per minute, one active request per user and eight per process. Overlap receives HTTP 429. The API returns 502 for invalid extraction, 504 for timeout and 503 for unavailable extraction. Planning failures can return a conversational fallback. The [browser panel](../../apps/web/src/components/dashboard/AiChatPanel.tsx) restores failed input and offers a search query when available. A transferred query requires manual selection. The previous map stays available until a new route or explicit edit replaces it.

Development diagnostics include correlation ID, model, prompt version, phase durations, model and tool counts, token usage, cache hits and misses, retry and replan counts, evaluation time, timeout and cancellation flags, outcome and estimated cost. The retry count uses repeated tool names after failure as a proxy. The combined duration covers intent and initial planning together. The first useful response is the terminal response in this non-streaming protocol. Logs exclude message text, addresses, coordinates, tool arguments, keys and session identifiers. Production and test logging are disabled. Reverse geocoding is outside registry counts.

## Live scenario ledger

Inputs were synthetic. All provider calls were real except explicitly controlled failures. GPS fixtures supplied downtown Toronto coordinates. Times below are per request in milliseconds, with sums excluding human and browser permission time. Tokens are input/output totals across the listed turns. Tool counts include cache hits. Direct probes used the service entry point, so HTTP status was verified separately in Chrome.

| Scenario and expectation | Actual result | Model calls / tools / hits | Time | Tokens | Verdict |
|---|---|---:|---:|---:|---|
| A. 1 City Hall Square to 700 Boylston Street, Boston. Resolve and route. | Two geocodes, destination clarification, choice 1, 2,653 m proposal | 1 / 3 / 0 | 4,265 + 883 | 1,973 / 363 | Pass after choice |
| B. Take me to the mall and stop for gas. Ask and resume. | Nearby mall options, choice 1, revised baseline/search/final plan, Petro-Canada stop, 2,225 m | 2 / 9 / 1 | 3,777 + 2,489 | 3,227 / 587 | Pass on 13.3 |
| C. Take me to the nearest coffee shop. Resume GPS. | GPS request, search and 201 m route | 1 / 2 / 0 | 1,931 + 1,415 | 1,960 / 281 | Pass |
| D. 10 Downing Street to Tower Bridge via Westminster Abbey then St Paul’s Cathedral. Preserve order and identity. | Two stops after choice 1, first returned Abbey Road Studios. 16,977 m | 1 / 5 / 0 | 7,144 + 3,829 | 1,863 / 561 | Fail on 13.1, wrong landmark |
| E. 1 Queen Street Auckland to Auckland Airport via coffee. Route through a stop. | One geocode timed out and the revised plan exhausted the budget | 2 / 2 completed / 0 | 9,804 | 3,271 / 795 | Fail |
| E2. Boston City Hall to Boston Public Library with coffee on the way. | Baseline, three searches, three route comparisons, cached final route via Boston News Cafe, 2,992 m | 1 / 10 / 1 | 6,353 | 1,968 / 524 | Pass |
| F. Downtown Toronto to Pearson Airport via gas, pharmacy and coffee in 20 minutes. Choose stops. | GPS, destination choice, infeasible proposal. Stop durations 600 + 1,800 + 1,200 seconds. Total 5,230.452 seconds. Deadline and order conflicts. | 5 / 17 / 8 | 3,472 + 6,132 + 2,948 | 10,241 / 1,571 | Partial |
| G. Boston A with one injected route timeout. Recover. | Choice 1, timeout feedback, revised route step, 2,653 m proposal | 2 / 4 / 0 | 4,702 + 1,981 | 2,883 / 424 | Pass on 13.1 |
| H. Change destination to the library during a controlled model stall. | Chrome received 504, restored text and transferred prior destination to Directions | 1 stalled extraction / 0 / 0 | 10,000 including polling | 0 reported | Pass at observed boundary |
| I. Boston A with persistent injected routing outage. | Two unavailable results, retained resolved endpoints, provider-specific fallback | 2 / 4 / 0 | 5,000 + 1,387 | 3,110 / 436 | Pass |
| J. Two overlapping identical authenticated messages. | Supertest held the first extraction, second returned 429, first returned 200. Separate concurrent confirmation tests enforce one trip. | 1 mocked / 0 / 0 | Individual duration unavailable | Fixture 100 / 50 | Pass in integration |

A, C and I used mini with effort none. B, E, E2 and F used mini defaults on 13.3. D and G used earlier mini prompts. The H stall replaced extraction in process. J used a scripted model. A separate G trial needed two revisions because the first referenced absent dependencies. It recovered in 4,037 + 2,779 ms. The earlier B trial failed to resolve a waypoint index. In Chrome, the mall choice sometimes prompted a separate gas-station selection.

## Execution traces and measurements

The Boston plan used independent `o1` and `d1` geocodes followed by `r1` dependent on both. The geocodes took 2,153 and 2,261 ms. The stored choice resumed with only a 437 ms route call. The Toronto coffee plan used `s1` nearby search then `s2` route dependent on `s1`. The GPS continuation spent 403 and 322 ms in these tools. The remaining 690 ms includes location labelling and overhead.

Boston E2 used `o1,d1 → r0 → s1 → r1`. Geocodes took 1,019 and 1,430 ms. The baseline took 409 ms. Searches took 330, 412 and 475 ms. Candidate routes took 317, 407 and 1,262 ms. The final route was a cache hit. G sent structured retryable timeout feedback to OpenAI, which returned a new route step with no unresolved dependencies. The real retry took 406 ms. The successful endpoints were reused without extra geocodes.

F used 1,630.452 seconds of driving and 3,600 seconds of stops against a 1,200-second limit. The estimated overrun was 4,030.452 seconds. The order evaluator also flagged a mismatch between category wording and resolved names. That additional conflict warrants investigation. The engine provides deadline alternatives such as later arrival. The probe captured conflict types and durations without recording the rendered alternatives.

| Metric | Before | After | Change |
|---|---:|---:|---|
| Simple trip to first clarification | 12,878 ms | 4,265 ms | 66.9% faster |
| Multi-stop to first clarification | 27,936 ms | 7,144 ms | 74.4% faster, identity issue |
| Clarification continuation | Unmeasured | 883 ms Boston | No paired sample |
| GPS continuation | 5,277 ms | 1,415 ms | 73.2% faster |
| GPS full journey | 11,057 ms | 3,346 ms | 69.7% faster |
| Along-route | Unmeasured | 6,353 ms Boston, 9,804 ms timeout Auckland | Different inputs |
| Constraint evaluation | Unmeasured | 375 ms cumulative in final F turn | Includes routing and estimates |
| Failed-tool recovery | Unmeasured | 1,981 ms after choice | Controlled timeout |
| Timeout fallback | Unmeasured | 10,000 ms browser including polling | Controlled stall |
| Model calls per request | 8 / 4 = 2.00 | 3 / 4 = 0.75 | 62.5% fewer |
| Input tokens per request | 16,778 / 4 = 4,194.5 | 5,796 / 4 = 1,449 | 65.5% fewer |
| Output tokens per request | 5,136 / 4 = 1,284 | 1,205 / 4 = 301.25 | 76.5% fewer |
| Estimated cost per request | Luna pricing unverified | $0.00244 mean on matched workloads | No defensible delta |
| Live task success | 1/3 completed within original scripted turns | 4/7 full successes across A, B, C, D, E, E2, F | Different workloads and follow-ups |

Matched turns comprise A initial, C initial and GPS continuation, and D initial. Each baseline workload ran once. The after column uses mini 13.3 for A/C and 13.1 for D. The after cost uses reported usage only. The associated first-response median was 12,878 ms before and 4,265 ms after, with worst observations of 27,936 and 7,144 ms. Across three mini GPS journeys the median was 3,461 ms and worst was 5,161 ms. Three Boston initial requests took 4,265, 4,395 and 4,702 ms including the controlled recovery setup. These small samples cannot support a meaningful p95. The success fraction is descriptive, with mixed prompt versions and a strict requirement for correct place identity.

## Browser and automated verification

Headless Chrome used a temporary profile, local Vite and Express, synthetic accounts, temporary PostgreSQL and browser-emulated GPS. The map canvas appeared. Two live coffee runs reached confirmation, HTTP 201, navigation start, a successful status update and History with Reopen. One displayed the 45-minute deadline, estimated arrival and detour. A separate mall run showed candidates and advanced to a gas choice. The timeout test returned 504 and preserved the input. Directions received search text. Full physical GPS, a complete live navigation journey and manual route completion after fallback remain unverified.

| Check | Result |
|---|---|
| npm test | 165 backend tests in 23 files, 56 frontend tests in 8 files, 221 total passed |
| npm run typecheck | Passed |
| npm run build | Passed with existing Vite directive and bundle-size warnings |
| Prisma validate | Passed |
| Prisma migrate deploy and status | All three migrations applied, isolated PostgreSQL schema up to date |
| Git diff and staged diff checks | Passed |

The [budget tests](../../apps/api/test/ai-budget.test.ts) cover cancellation, stale results, remaining time, SDK retry suppression, parallel reads, cache reuse and invalidation. [API tests](../../apps/api/test/ai.integration.test.ts) exercise overlap, rate limits and privacy-safe diagnostics. [Chat tests](../../apps/web/src/test/ai-chat.test.tsx) exercise fallback and retained input. Existing tests exercise the deterministic constraints, confirmation, persistence, history, map, simulation and navigation. The fixture snapshots exclude the live timer. The former diagnostic assertion for raw data now checks its absence.

## Compliance and remaining issues

The implemented deadline applies to one authenticated chat turn. A meaningful clarification or GPS request can arrive within the target while the full journey exceeds it. The application uses bounded synchronous turns and explicit continuation. There is no background polling or streaming. Model plan quality, geocoding ambiguity and provider latency remain the main risks. A wider labelled set is needed to establish repeatable live success. The London and Toronto cases need additional identity and order verification. The browser timeout has little margin for transport overhead. Production diagnostics and distributed limits remain outside the current implementation.

## Change inventory and commits

Created `apps/api/src/ai/budget.ts`, `apps/api/test/ai-budget.test.ts`, this report and `docs/IMPLEMENTATION_REPORT.md`. Updated `.env.example`, README, decisions and AI usage documentation. The code commit updated AI service, validation, chat, routes, state, orchestration, execution-plan validation, executor, tool registry and planner helpers. It also updated place and routing adapters and types, shared contracts, the web AI client, chat panel, dashboard, search components and test fixtures. No files removed.

- `4cf4505` combines planning, enforces request limits and cancellation, adds safe fallback and regression tests.
- The documentation commit containing this report records the measurements, decisions and consolidated implementation status.
