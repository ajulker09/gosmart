# AI-Assisted Development

> Historical record (8daaccc). Development assistance and review notes. See the [archive index](README.md) for context.

AI assistance also covered the wrong-turn simulator, the Geoapify forward routing point, automated regression tests and live Chrome verification of saved trips.

GoSmart is being developed with AI assistance. This record makes that collaboration visible and keeps human review central.

## Current module

AI assistance was used to scaffold the initial monorepo, write configuration and documentation, implement health checks and backend/frontend authentication, establish the practical Material-inspired GoSmart interface, add local PostgreSQL infrastructure, integrate Prisma, translate the approved database design into a schema and migrations, add Vitest, Supertest, and React Testing Library coverage with CI, integrate MapLibre with Geoapify's OSM Bright basemap, add one-shot browser geolocation with manual origin selection, implement server-owned Geoapify place-search and ordered-routing adapters, build the frontend route planner and visualization, redesign the dashboard as a responsive map-and-tools split layout, add live navigation with guarded rerouting and a development driving simulator, add saved-trip persistence and history, fix navigation camera, arrival, and trip-lifecycle issues found during verification, add the OpenAI chat pipeline, structured trip-intent extraction, bounded session conversation context, agentic proposal confirmation, stabilize conversational navigation with stored location candidates and current-location planning, move production tool ordering to schema-constrained OpenAI execution plans with bounded replanning, add context-aware clarification for ambiguous destinations and place categories, add deterministic constraint evaluation and bounded route optimization, and run automated and live verification.

The database design was developed collaboratively through an interactive design discussion. The project owner made and approved the key decisions on scope reduction, temporary conversation retention, preference management, dynamic preference categories, and explicit preference-intent detection. AI assisted with analysis, schema implementation, documentation, and verification; generated changes remain subject to project-owner review.

The project owner remains responsible for reviewing the generated code, understanding architectural choices, approving changes, and deciding what enters version control. Git commits for the navigation and trip-persistence work were created after the project owner requested logical commits following successful verification.

## Working principles

- AI-generated changes are reviewed and verified with the same care as human-authored changes.
- Secrets and private data must not be placed in prompts, source files, logs, or commits.
- AI output is not treated as trusted input. Code must pass relevant checks, and security-sensitive behavior needs explicit human review.
- Material AI contributions and limitations should be recorded here as the project evolves.
- AI should support learning: explanations should make data flow, tradeoffs, and assumptions understandable.

## Stage 13

Stage 13.1 used AI assistance for the browser reproduction, deadline and progress changes, structured clarification controls, validation repairs, regression tests and live verification.

AI assistance profiled the existing planner, implemented the shared deadline and combined structured response, added regression tests, exercised live providers and headless Chrome, and documented the results. The project owner retains responsibility for reviewing these changes and confirming personal contributions.

## Interface polish and proposal cleanup

AI assistance refined the dashboard styling, chat layout and map framing, implemented cleanup of rejected and cancelled trip proposals, added regression tests, and verified the interface in the browser at desktop and mobile sizes.

## Persistent conversations

AI assistance designed the conversation schema and contracts, implemented the backend and frontend through parallel agents, added persistence and isolation tests, ran live browser journeys and documented the results.

## Conversational reliability refinements

AI assistance traced the GPS consent handoff, persisted conversation state, provider search fallbacks, draft invalidation and route evaluation paths. It implemented conversation-scoped fresh GPS reuse, explicit chat consent before browser permission, bounded progressive local search, provider-result distance filtering, direct-route suitability checks, one-answer draft approvals and focused cross-region regression tests. Automated verification used the isolated PostgreSQL test database; no live provider credentials or physical GPS were used for this refinement.

## Navigation request completion

AI assistance traced live OpenAI tool calls and Geoapify results in a synthetic Chrome session with emulated GPS. It implemented the navigation completion checks and regression tests for premature replies, consent, location reuse and rejected edits.

AI assistance also traced multi-stop planning, implemented geographic checks for cached results and bounded provider fallbacks, corrected visit estimates and deadline parsing, and verified local timezone recovery in Sydney.

## Runtime scope

The runtime uses native OpenAI function calls. The model chooses actions and questions from the current draft and verified results. TypeScript authorizes tools, applies edits, evaluates constraints and requires explicit confirmation before saving. The overhaul used AI assistance for the architecture, parallel implementation and testing, verification with live providers and documentation. The project owner retains responsibility for review.
