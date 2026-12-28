# Conversational AI overhaul

> Historical record (87e3fb6). Implementation notes before the final report. See the [archive index](README.md) for context.

## 8–10. Verification, cleanup and documentation

A second GPS trip used the nearest station. The comparison check revealed a dropped 10-minute visit and a zero-call response without a terminal NDJSON line. Corrected both and repeated the comparison. The evaluated arrivals were 12:37 and 12:38 PM against a 12:28 deadline. The alternate card retained the visit and conflict, took 499 ms and required no model calls. The full suite passed 139 backend and 67 frontend tests. Type checks, production builds and diff checks passed.

Completed the integrated code commit `87e3fb6` and [final report](AI_OVERHAUL_REPORT.md). The browser checks did not cover physical GPS or every possible edit. The ten-second target remains unmet on slower turns. No push.

## 2–7. Integrated implementation

- The state agent delivered session cloning, stable stops, explicit edits and candidate/alternative choices. Eight focused tests passed.
- The tools agent integrated verified registry reads, bounded search, route evaluation and comparison. Six focused tests passed.
- The verification agent migrated graph-specific tests to iterative conversations and ran 33 targeted tests. The lead retired the old orchestrator, planner, reducer, policy, executor and graph schema and migrated the remaining constraint edit tests.
- The lead integrated native OpenAI Responses function calls, dynamic context and the bounded loop. A development switch was removed from source and the local environment. The dashboard now routes AI preview saves back to chat confirmation. Type checks passed before final refinements.

## 8. Browser checks in progress

Live headless Chrome used isolated PostgreSQL, Vite, Express, the configured `gpt-6-luna` and Geoapify. The first API trial needed seven calls and 12.3 seconds. A first browser trial returned text after a baseline request. Fixed the zero-stop baseline and narrowed subsequent tools. Two early Chrome sessions lost authentication during parallel test cleanup, so browser checks now run separately from database tests.

Successful journeys so far, in browser milliseconds including transport and rendering, excluding human response time.

- Toronto City Hall → CN Tower, 8,166 ms, verified route and rejection.
- Mall via coffee and gas, 17,231 + 4,526 + 4,672 + 4,243 ms. Typed CF Toronto Eaton Centre, button selections for Hailed Coffee and Petro-Canada. No repeated searches. Rejection cleared the preview.
- Current location → nearest coffee, 14,122 ms across GPS and continuation, Mieluna Cafe at 201 m.
- City Hall → CN Tower via Royal Ontario Museum, 10,102 ms. Changed destination to Casa Loma in 8,779 ms with 15-minute stop and two-hour limit retained.
- Airport in five minutes, 9,275 ms. Estimated arrival 12:46 PM against 12:23 PM. Explicit removal and reevaluation took 4,005 ms.
- Boston City Hall → Boston Public Library, 9,376 ms. Confirmation returned 201 and History displayed PLANNED.

Follow-up checks cover GPS continuation, alternative arrival estimates and local time formatting. Remaining work includes final review, full suite, type checks and builds, commits and the final report.

Branch `feature/conversational-ai` from `ff299b2`. The original branch remains available. The working tree already contained temporary acknowledgement mode, the architecture audit, an untracked assessment audit and a deleted historical performance report. Keep unrelated audit changes separate.

## 1. Architecture and contracts

Reviewed AGENTS.md, the source audit, implementation report, historical performance report from Git and existing chat, tool, confirmation and constraint code. The new [contracts](../../apps/api/src/ai/agent-contracts.ts) keep a session draft with stable place identities, provider evidence, revision and clarification state. The existing shared HTTP response, proposal, GPS and progress contracts remain in use.

The model will use native function calls with compact context. The server applies edits, authorizes reads, validates provider evidence and feeds results back until a question, conversational reply or verified proposal. Confirmation stays on its authenticated endpoint. Reuse the registry, provider adapters, ranking, constraint engine, optimizer, budget and frontend. Retire the graph validator, graph executor, old planner, extraction and replanning prompts after integration.

## How I used Codex for implementation

- I used a Codex agent to implement the conversation store and draft edits, choice handling and state tests (milestones 2 and 4).
- I used a Codex agent to implement native tool execution, constraint evaluation and tool tests (milestones 5 and 6).
- I used a Codex agent for migration of legacy graph and chat tests and targeted recovery, cancellation, isolation and authorization checks (milestone 8).
- I used the lead Codex agent for model context, function declarations, iterative loop, HTTP integration, frontend, cleanup, live testing and documentation (milestones 3, 5, 7–10).

Next steps include targeted checks, integration, six live browser journeys, full verification, removal of obsolete code and a final evidence report. No push.
