# AI-Assisted Development

GoSmart is being developed with AI assistance. This record makes that collaboration visible and keeps human review central.

## Current module

AI assistance was used to scaffold the initial monorepo, write configuration and documentation, implement health checks and backend/frontend authentication, establish the practical Material-inspired GoSmart interface, add local PostgreSQL infrastructure, integrate Prisma, translate the approved database design into a schema and migrations, add Vitest, Supertest, and React Testing Library coverage with CI, integrate MapLibre with Geoapify's OSM Bright basemap, add one-shot browser geolocation with manual origin selection, implement server-owned Geoapify place-search and ordered-routing adapters, build the frontend route planner and visualization, and run verification commands.

The database design was developed collaboratively through an interactive design discussion. The project owner made and approved the key decisions on scope reduction, temporary conversation retention, preference management, dynamic preference categories, and explicit preference-intent detection. AI assisted with analysis, schema implementation, documentation, and verification; generated changes remain subject to project-owner review.

The project owner remains responsible for reviewing the generated code, understanding architectural choices, approving changes, and deciding what enters version control. No Git commit was created automatically.

## Working principles

- AI-generated changes are reviewed and verified with the same care as human-authored changes.
- Secrets and private data must not be placed in prompts, source files, logs, or commits.
- AI output is not treated as trusted input. Code must pass relevant checks, and security-sensitive behavior needs explicit human review.
- Material AI contributions and limitations should be recorded here as the project evolves.
- AI should support learning: explanations should make data flow, tradeoffs, and assumptions understandable.

## Not yet implemented

There is no runtime AI integration in the application. No model provider, prompt system, agent loop, vector store, or AI-related user data processing has been added.
