# Conversational AI overhaul

Branch `feature/conversational-ai` from `ff299b2`. The original branch remains available. The working tree already contained temporary acknowledgement mode, the architecture audit, an untracked assessment audit and a deleted historical performance report. Keep unrelated audit changes separate.

## 1. Architecture and contracts

Reviewed AGENTS.md, the source audit, implementation report, historical performance report from Git and existing chat, tool, confirmation and constraint code. The new [contracts](../apps/api/src/ai/agent-contracts.ts) keep a session draft with stable place identities, provider evidence, revision and clarification state. The existing shared HTTP response, proposal, GPS and progress contracts remain in use.

The model will use native function calls with compact context. The server applies edits, authorizes reads, validates provider evidence and feeds results back until a question, conversational reply or verified proposal. Confirmation stays on its authenticated endpoint. Reuse the registry, provider adapters, ranking, constraint engine, optimizer, budget and frontend. Retire the graph validator, graph executor, old planner, extraction and replanning prompts after integration.

## Ownership and remaining work

- State agent owns the conversation store and draft edits, choice handling and state tests (milestones 2 and 4).
- Tools agent owns native tool execution, constraint evaluation and tool tests (milestones 5 and 6).
- Verification agent owns migration of legacy graph and chat tests and targeted recovery, cancellation, isolation and authorization checks (milestone 8).
- Lead owns model context, function declarations, iterative loop, HTTP integration, frontend, cleanup, live testing and documentation (milestones 3, 5, 7–10).

Next steps include targeted checks, integration, six live browser journeys, full verification, removal of obsolete code and a final evidence report. No push.
