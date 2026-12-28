# Persistent AI conversations report

> Historical record (cd1aaa1). User-owned conversations before later GPS changes. See the [archive index](README.md) for context.

Branch `feature/conversation-persistence`, created from `feature/conversational-ai` at `a9ccf3c`.

## Architecture

Previously each login session had one conversation in a process-local map. It held at most 12 messages, expired after 30 minutes and was lost on restart. The browser kept its own transcript.

Now a user can own many conversations. PostgreSQL is the only authoritative store for their messages and agent state. Process memory holds only in-flight turns, cancellation and concurrency bookkeeping. The native function-calling loop, tool registry, constraint engine and proposal confirmation rules are unchanged.

## Database

Migration `20261227190000_persistent_conversations` adds three tables. Existing users and trips were unaffected.

```mermaid
erDiagram
    User ||--o{ Conversation : owns
    Conversation ||--o{ ConversationMessage : contains
    Conversation ||--|| ConversationState : remembers
    User ||--o{ Trip : owns
```

- `Conversation`: UUID, owner, title of up to 80 characters, `autoTitle`, creation and activity timestamps. Indexed by `(userId, updatedAt DESC, conversationId DESC)`.
- `ConversationMessage`: UUID, conversation, integer `position`, role, content, optional JSONB metadata, optional `requestId` and timestamp. `(conversationId, position)` and `(conversationId, requestId)` are unique.
- `ConversationState`: one row per conversation with the JSONB agent state, `schemaVersion` 1, `revision` and timestamp.

Deleting a conversation cascades to its messages and state. Confirmed trips stay in `Trip`. The state records up to 20 confirmed trip IDs, and restoration loads the latest one through the owner-scoped trip service. The unused legacy `PlanningSession` table was left in place.

## Lifecycle and API

| Endpoint | Result |
| --- | --- |
| `GET /api/conversations?cursor=&limit=` | Summaries by latest activity, 30 per page by default and 50 at most |
| `POST /api/conversations` | 201 with a "New chat" and empty state at revision 0 |
| `GET /api/conversations/:id` | Latest 100 messages and restored planning state |
| `GET /api/conversations/:id/messages?before=` | The previous 100 messages |
| `PATCH /api/conversations/:id` | Renamed summary |
| `DELETE /api/conversations/:id` | 204 |
| `POST /api/conversations/:id/messages` | Turn result as JSON or NDJSON |
| `POST /api/conversations/:id/proposals/:proposalId/confirm` | 201 or 200 with the trip and conversation revision |
| `POST /api/conversations/:id/proposals/:proposalId/reject` | 200 with the conversation revision |

Contracts are in `packages/shared/src/index.ts`. A turn sends the existing chat fields plus `expectedRevision` and a UUID `requestId`.

The first meaningful turn sets a title of up to 60 characters from the draft's places or the user's request, without a model call. Greetings are skipped. A manual rename disables automatic titling and does not change ordering.

## State persistence and restoration

`ConversationState.state` reuses the existing agent state: origin, destination, ordered stops with stable IDs, candidates and selections, constraints, the pending question, choices, routes, the proposal, alternatives, planning status, recent tool results and confirmed trip IDs. State is validated with Zod on write and read. Route comparisons use structural equality because JSONB reorders keys.

Each turn authenticates the user, checks ownership, loads a consistent snapshot, runs the agent on that working copy, validates the result and commits messages and state in one transaction.

Reopening restores messages and the actionable choices on the latest assistant message with their original IDs. A valid proposal returns with its constraints and alternatives. A confirmed conversation returns its saved trip.

Time-sensitive evidence is handled separately:

- The device GPS reading is not stored. On the next turn a GPS origin is kept only if a fresh reading at the same coordinates arrives. Otherwise it is cleared and the agent can request a new location. The browser refreshes GPS before resuming such a trip when permission is already granted.
- Tool results and proposals expire after 15 minutes. Stale routes are dropped at the start of a turn while the draft and clarification choices remain. An expired proposal is restored as an expired notice with a **Refresh route** action.
- Clock-time arrival and departure requirements are resolved from when they were set, in the trip's timezone. Relative wording such as "in 20 minutes" follows the current time. Evaluation always uses the current clock.
- Confirmation keeps its ID, revision, expiry, feasibility and acknowledgement checks.

## Context management

The full visible history is stored. A turn loads the latest 12 messages, and the model receives the latest 6, each limited to 600 characters, plus the latest request. The compact context includes the draft, candidates, pending question, GPS status, route summary, proposal feasibility and constraint evaluation summaries. Requirements live in the draft, so they survive after older messages leave this window.

## Concurrency and cancellation

- One active turn per conversation, two per user and eight per process.
- Stale revisions and repeated request IDs return 409 `conversation_conflict` before any model work. The commit repeats the check with a conditional update under a row lock.
- Failed, timed-out and cancelled turns write nothing. The budget is checked inside the transaction. After a successful commit the result is returned.
- Confirmation retries against the latest state so a saved trip is recorded without overwriting newer changes.
- The browser keeps a pending proposal when a turn is cancelled and returns the unsent message to the input.

## Security

All routes require authentication and writes require a trusted origin. Every query is scoped by the authenticated user ID. Foreign and unknown IDs return 404 and malformed IDs return 400. Rate limits apply to management and chat routes. Errors are generic, and logs exclude message content, drafts and coordinates. The browser stores only the last active conversation ID per user.

## Frontend

`AiChatPanel` owns the list and active conversation. `ConversationBar` shows the title, a **New chat** button and a list with rename, confirmed deletion, loading, empty and error states. `ConversationSession` is remounted on each switch, which aborts the previous request, and a generation check discards late responses.

The dashboard reopens the remembered or most recent conversation. Its map state is applied when AI Chat is opened. Switching clears the previous unconfirmed preview without rejecting it. During navigation, chat-driven map changes wait until navigation ends. Deleting the active conversation opens the next most recent one or a fresh chat.

## Browser verification

Live journeys used the development dashboard with OpenAI and Geoapify.

1. Independent conversations: a multi-stop Memorial University to Signal Hill trip and a separate Avalon Mall to Costco trip stayed isolated. Returning restored the first trip's messages, draft, proposal and 10.4 km route.
2. Clarification restoration: a coffee and gas request produced seven options. After a refresh the same options returned, and choosing one continued to a proposal that kept both stop durations in order.
3. Backend restart: after the API process restarted, changing a pharmacy stop from 10 to 20 minutes left the 90-minute limit and 9 PM deadline intact.
4. Proposal restoration: switching away and back restored the proposal and 5.8 km preview. Confirming saved the trip with its constraints to History.
5. Concurrent switching: switching during a turn aborted it, left the source revision unchanged and did not affect the other conversation or its map.
6. Rename, delete and authorization: renaming persisted, deleting a conversation kept its confirmed trip, and logged-out requests to all nine endpoints returned 401. Cross-user access is covered by integration tests.

Logout and login restored the conversation, and manual Directions still worked. A follow-up check confirmed that after a reload Directions stays empty until AI Chat is opened, and the transcript opens at the latest content.

## Automated verification

- API: 157 tests passed in 19 files, including 14 in `conversations.persistence.test.ts`.
- Web: 79 tests passed in 11 files.
- `npm run typecheck` and `npm run build` passed.
- `prisma validate` passed and `prisma migrate status` reports the schema up to date. `prisma migrate diff` reports only a formatting difference in the pre-existing `PlanningSession.expiresAt` default.

## Performance

Eleven completed live AI turns had a median of 6.2 s and a mean of 6.6 s, ranging from 1.8 s to 13.9 s. Two exceeded the 10-second objective.

Over 15 requests each, listing conversations had a median of 9.3 ms and loading a conversation with a proposal had a median of 16.1 ms. Creating took 27–385 ms, confirming 150 ms, renaming 172 ms and deleting 79 ms.

## Known limitations

- Stored candidates are not refreshed automatically.
- A selected GPS origin remains in the draft and proposal geometry as part of the plan, but it is not treated as a fresh reading.
- Switching conversations cancels an in-progress turn without notice.
- If a turn commits just as the client cancels it, the next message triggers a conflict reload.
- Active-turn limits are per process. The revision check still protects writes across processes.
- Changes in another tab appear after a reload or conflict.
- Automatic titles are set once.
- Conversations are retained until deleted.
- An anchored departure time can be in the past when a conversation is resumed later.

## Files

Created:

- `apps/api/prisma/migrations/20261227190000_persistent_conversations/migration.sql`
- `apps/api/src/conversations/conversations.routes.ts`, `conversations.service.ts`, `conversations.validation.ts`
- `apps/api/src/ai/conversation-title.ts`
- `apps/api/test/conversation.fixture.ts`, `conversations.persistence.test.ts`
- `apps/web/src/api/conversations.ts`
- `apps/web/src/components/dashboard/ConversationBar.tsx`, `ConversationSession.tsx`
- `apps/web/src/test/conversation.mock.ts`, `conversation-persistence.test.tsx`, `conversation-isolation.test.tsx`
- `docs/CONVERSATION_PERSISTENCE_PROGRESS.md`, `docs/CONVERSATION_PERSISTENCE_REPORT.md`

Modified:

- `packages/shared/src/index.ts`, `apps/api/prisma/schema.prisma`, `apps/api/src/app.ts`
- `apps/api/src/ai/`: `agent-contracts.ts`, `agent-tools.ts`, `ai-chat.service.ts`, `ai.schemas.ts`, `ai.service.ts`, `constraint-planning.ts`, `conversation.store.ts`, `draft.ts`, `proposal.service.ts`, `tool-registry.ts`
- `apps/api/test/`: `ai-budget.test.ts`, `ai-chat.service.test.ts`, `ai.integration.test.ts`, `constraint-engine.test.ts`, `conversational-navigation.test.ts`, `draft.test.ts`, `proposal.integration.test.ts`, `setup.ts`
- `apps/web/src/api/ai.ts`, `apps/web/src/api/trips.ts`, `apps/web/src/components/dashboard/AiChatPanel.tsx`, `apps/web/src/pages/DashboardPage.tsx`
- `apps/web/src/test/`: `ai-chat.test.tsx`, `authentication.test.tsx`, `proposal-cleanup.test.tsx`, `route-planner.test.tsx`, `setup.ts`, `trip-dashboard.test.tsx`
- `README.md` and `docs/`: `IMPLEMENTATION_REPORT.md`, `ai-usage.md`, `database-design.md`, `decisions.md`, `testing.md`

Removed:

- `apps/api/src/ai/ai.routes.ts`

## Commits

- `4847ab4` Add persistent conversation schema and shared API contracts
- `b152619` Persist AI conversations in PostgreSQL behind owned conversation routes
- `eb51e31` Add conversation management and restoration to the AI chat dashboard
- `e009ff6` Cover conversation persistence and defer background restoration until AI Chat opens
- The documentation commit that adds this report
