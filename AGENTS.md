# GoSmart Project Conventions

These instructions apply to the entire repository.

## Development approach

- Implement only the module or feature explicitly requested. Do not pre-build anticipated AI, mapping, authentication, or database features.
- Prefer the smallest design that clearly solves the current requirement. Add abstractions only when they remove demonstrated duplication or complexity.
- Keep frontend, backend, and shared contracts separated by their workspace boundaries.
- Favor readable, strongly typed code. Avoid `any`; validate untrusted runtime data at system boundaries when those boundaries are introduced.
- Record consequential architectural choices and tradeoffs in `docs/decisions.md`.
- Keep `docs/ai-usage.md` accurate when AI materially assists development.

## Code and verification

- Use TypeScript strict mode and preserve the existing formatting style.
- Use shared types only for real cross-workspace contracts; keep workspace-specific types local.
- Before handing off a change, run the relevant type checks and builds. Test behavior affected by the change.
- Add dependencies only when the standard platform or current dependencies cannot reasonably meet the need. Explain each new dependency.
- Keep documentation and `.env.example` synchronized with behavior.

## Security

- Never commit secrets, credentials, tokens, personal data, or populated `.env` files.
- Treat request data, environment variables, model output, and third-party responses as untrusted input.
- Do not expose internal error details or stack traces to clients.
- Apply least privilege to future services and credentials.
- Do not weaken security controls for development convenience. Document security-sensitive decisions.

## Complexity limits

- Do not introduce frameworks, infrastructure, containers, services, or architectural layers before they are needed.
- Do not create speculative generic utilities or premature extension points.
- Prefer direct control flow and standard library features over clever abstractions.
- Keep modules focused and names explicit so a learner can follow data flow end to end.
