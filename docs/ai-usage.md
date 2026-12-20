# AI-Assisted Development

GoSmart is being developed with AI assistance. This record makes that collaboration visible and keeps human review central.

## Current module

AI assistance was used to scaffold the initial monorepo, write configuration and documentation, implement the application health-check flow, add the local PostgreSQL Compose infrastructure, integrate Prisma for a database connectivity check, and run verification commands.

The project owner remains responsible for reviewing the generated code, understanding architectural choices, approving changes, and deciding what enters version control. No Git commit was created automatically.

## Working principles

- AI-generated changes are reviewed and verified with the same care as human-authored changes.
- Secrets and private data must not be placed in prompts, source files, logs, or commits.
- AI output is not treated as trusted input. Code must pass relevant checks, and security-sensitive behavior needs explicit human review.
- Material AI contributions and limitations should be recorded here as the project evolves.
- AI should support learning: explanations should make data flow, tradeoffs, and assumptions understandable.

## Not yet implemented

There is no runtime AI integration in the application. No model provider, prompt system, agent loop, vector store, or AI-related user data processing has been added.
