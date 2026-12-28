# Persistent AI conversations

> Historical record (cd1aaa1). Migration and integration notes. See the [archive index](README.md) for context.

Branch `feature/conversation-persistence` from `a9ccf3c` on `feature/conversational-ai`. No push.

## Status

- [x] 1. Architecture, shared contracts and migration
- [x] 2. Conversation lifecycle and API
- [x] 3. Persistent AI state integration
- [x] 4. Context management
- [x] 5. Conversation restoration
- [x] 6. Frontend conversation management
- [x] 7. Reliability, security and performance
- [x] 8. Verification
- [x] 9. Cleanup and documentation

## 1. Architecture and database

Reviewed AGENTS.md, `AI_OVERHAUL_REPORT.md`, the Prisma schema, conversation store, AI service, chat service and dashboard. The migration `20261227190000_persistent_conversations` adds `Conversation`, `ConversationMessage` and `ConversationState`. Existing users and trips were unchanged after applying it. The unused `PlanningSession` table remains untouched.

`ConversationState.state` stores the existing agent `ConversationState` without its `history`. History lives only in `ConversationMessage`. Confirmed trips stay in `Trip`; the state keeps their IDs.

## API contract

All routes require authentication. Writes require a trusted origin. Unknown or foreign conversation IDs return 404.

| Method and path | Request | Response |
| --- | --- | --- |
| `GET /api/conversations` | `?cursor=&limit=` | `ConversationListResponse`, newest activity first |
| `POST /api/conversations` | empty body | 201 `ConversationDetail` with empty state |
| `GET /api/conversations/:id` | | `ConversationDetail` with the latest 100 messages |
| `GET /api/conversations/:id/messages` | `?before=<position>` | `ConversationMessagesResponse` |
| `PATCH /api/conversations/:id` | `RenameConversationRequest` | `ConversationResponse` |
| `DELETE /api/conversations/:id` | | 204 |
| `POST /api/conversations/:id/messages` | existing chat body plus `expectedRevision` and `requestId` | `ConversationTurnResponse`, JSON or NDJSON |
| `POST /api/conversations/:id/proposals/:proposalId/confirm` | existing body | 201 or 200 `ConversationProposalResponse` |
| `POST /api/conversations/:id/proposals/:proposalId/reject` | existing body | 200 `ConversationRevisionResponse` |

A stale revision or duplicate `requestId` returns 409 with `code: "conversation_conflict"`. The frontend then reloads that conversation.

## How I used Codex for implementation

- I used the lead agent for shared contracts, schema, migration, progress, integration, commits and report.
- I used the backend agent for `apps/api/src` and existing `apps/api/test` files.
- I used the frontend agent for `apps/web/src`.
- I used the verification agent for new backend and frontend persistence tests and live browser journeys.

## 2–5. Backend

`/api/conversations` replaces `/api/ai`. Each turn loads an owned snapshot, runs the existing agent and commits messages and state in one revision-checked transaction. Stale route evidence is dropped on resume while the draft and clarification choices remain. API tests pass.

## 6. Frontend

`ConversationBar` manages conversations and each switch mounts a new `ConversationSession`. Map updates wait while navigation is active. Web tests pass.

## 7–8. Reliability and verification

Added 21 persistence and isolation tests and ran all six live browser journeys. Fixed background restoration so the proposal preview waits until AI Chat opens and the transcript scrolls to the latest message. 157 API and 79 web tests pass, along with type checks and production builds.

## 9. Documentation

The session-only store and `/api/ai` routes are removed. See the [report](CONVERSATION_PERSISTENCE_REPORT.md).
