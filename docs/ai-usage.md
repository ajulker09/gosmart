# AI-Assisted Development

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

## Runtime scope

The runtime AI integration extracts structured trip intent, including whether a destination is explicit, ambiguous, generic, delegated, or governed by a selection criterion, and whether a requirement is a hard constraint or a soft preference. OpenAI then produces a schema-constrained execution plan that selects allowlisted tools, order, dependencies, and whether clarification is required. TypeScript validates and executes that plan, reuses stored candidates and current-location handling, presents verified options when a preference is unresolved, evaluates constraints with provider-derived routes, and asks the model to replan after structured tool or conflict feedback. Pending proposals require explicit application-side confirmation before persistence. Violated hard constraints cannot be confirmed, and unknown hard constraints require acknowledgement. It does not persist conversations, claim globally optimal routes, invent prices or accessibility, use vector storage, or let the model authorize writes.
