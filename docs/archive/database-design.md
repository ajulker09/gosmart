# Database Design

> Historical record (8daaccc). Schema and retention choices. See the [archive index](README.md) for context.

## Overview

GoSmart uses PostgreSQL 17 through Prisma. The schema supports registered users, one active authentication session per user, persistent AI conversations, confirmed trip history, routing and personal preferences, and privacy-conscious AI evaluation events. Each conversation stores its message history and a JSONB agent state.

## Entity relationship diagram

```mermaid
erDiagram
    User ||--o| Session : has
    User ||--o| PlanningSession : plans_with
    User ||--o{ Conversation : chats_in
    Conversation ||--o{ ConversationMessage : contains
    Conversation ||--|| ConversationState : remembers
    User ||--o{ Trip : owns
    Trip ||--o{ Stop : contains
    User ||--o| RoutingPreference : configures
    User ||--o{ PersonalPreference : saves

    User {
        uuid userId PK
        varchar name
        varchar email UK
        text passwordHash
        timestamptz createdAt
        timestamptz updatedAt
    }
    Session {
        uuid sessionId PK
        uuid userId FK,UK
        text tokenHash UK
        timestamptz createdAt
        timestamptz expiresAt
    }
    PlanningSession {
        uuid planningSessionId PK
        uuid userId FK,UK
        jsonb context
        timestamptz createdAt
        timestamptz updatedAt
        timestamptz expiresAt
    }
    Conversation {
        uuid conversationId PK
        uuid userId FK
        varchar title
        boolean autoTitle
        timestamptz createdAt
        timestamptz updatedAt
    }
    ConversationMessage {
        uuid messageId PK
        uuid conversationId FK
        int position
        ConversationRole role
        text content
        jsonb metadata
        uuid requestId
        timestamptz createdAt
    }
    ConversationState {
        uuid conversationId PK,FK
        jsonb state
        int schemaVersion
        int revision
        timestamptz updatedAt
    }
    Trip {
        uuid tripId PK
        uuid userId FK
        uuid confirmationKey
        TripStatus status
        int totalDistanceMeters
        int estimatedDurationSeconds
        timestamptz arrivalDeadline
        jsonb constraints
        timestamptz createdAt
        timestamptz updatedAt
        timestamptz completedAt
    }
    Stop {
        uuid stopId PK
        uuid tripId FK
        int position UK
        StopType type
        text name
        text address
        float latitude
        float longitude
        text providerPlaceId
        int estimatedDurationSeconds
        StopStatus status
    }
    RoutingPreference {
        uuid preferenceId PK
        uuid userId FK,UK
        boolean avoidHighways
        boolean avoidTolls
        boolean avoidFerries
        timestamptz updatedAt
    }
    PersonalPreference {
        uuid preferenceId PK
        uuid userId FK
        text category
        text preference
        timestamptz createdAt
        timestamptz updatedAt
    }
    EvaluationEvent {
        uuid eventId PK
        uuid requestId
        EvaluationEventType eventType
        text operationName
        EvaluationStatus status
        int latencyMs
        int inputTokens
        int outputTokens
        decimal estimatedCost
        text errorCode
        timestamptz createdAt
    }
```

`EvaluationEvent` deliberately has no user foreign key and remains independent of user identity.

## Entities

- **User:** Registered account identity. `userId` is the primary key; `email` is unique and limited to 254 characters. Only a password hash is stored.
- **Session:** Authentication session. `sessionId` is the primary key; `userId` is a unique foreign key and `tokenHash` is unique, limiting a user to zero or one session.
- **Conversation:** A user-owned AI chat. `autoTitle` stays true until the first meaningful turn names it or the user renames it. `updatedAt` changes with conversation activity.
- **ConversationMessage:** Ordered user and assistant messages. `metadata` holds small turn details and `requestId` identifies the turn that wrote the message.
- **ConversationState:** The authoritative agent state for one conversation, with a schema version and an optimistic-concurrency revision. Confirmed trips are referenced by ID inside the JSONB state.
- **PlanningSession:** Unused legacy table for temporary AI planning state. `planningSessionId` is the primary key; the unique `userId` foreign key limits each user to zero or one planning session. `context` is JSONB and the initial expiry defaults to 24 hours after creation.
- **Trip:** Confirmed trip owned by a user. Status is `PLANNED`, `IN_PROGRESS`, `COMPLETED`, or `CANCELLED`; deadline, extra JSONB constraints, and completion time are nullable. Confirmed AI proposals may store the arrival deadline and the evaluated constraint JSON in those existing columns.
- **Stop:** An origin, waypoint, or destination belonging to a trip. `(tripId, position)` is unique, so ordering cannot contain duplicates within a trip. Status is `PENDING`, `VISITED`, or `SKIPPED`.
- **RoutingPreference:** One structured routing configuration per user with false defaults for avoiding highways, tolls, and ferries.
- **PersonalPreference:** Flexible user preference text grouped by a dynamic text category. Categories are intentionally not an enum.
- **EvaluationEvent:** User-independent operational record for `MODEL_CALL`, `TOOL_CALL`, `VALIDATION`, or `REQUEST_OUTCOME`. Status is `SUCCESS`, `FAILURE`, or `TIMEOUT`; estimated cost is nullable `DECIMAL(12,6)` USD.

All primary keys and request identifiers are UUIDs. All timestamps use `TIMESTAMPTZ(6)`.

## Constraints and indexes

- Foreign keys cascade on user or trip deletion: sessions, planning sessions, trips, stops, routing preferences, and personal preferences cannot outlive their owner.
- Unique indexes enforce user email, session user and token hash, planning-session user, routing-preference user, stop position within a trip, and `(Trip.userId, Trip.confirmationKey)`. `confirmationKey` is nullable so trips created before that column was added remain valid.
- Deleting a conversation cascades to its messages and state. Trips have no foreign key to conversations.
- `(ConversationMessage.conversationId, position)` and `(ConversationMessage.conversationId, requestId)` are unique.
- Query indexes cover `(Conversation.userId, Conversation.updatedAt DESC, Conversation.conversationId DESC)`, `(Trip.userId, Trip.createdAt)`, `(PersonalPreference.userId, PersonalPreference.category)`, and `(EvaluationEvent.requestId, EvaluationEvent.createdAt)`. Their leading columns also support foreign-key and request lookups, avoiding redundant indexes.
- Database checks require non-negative trip distances and durations, stop positions and durations, evaluation latency/token counts/cost, latitude from -90 through 90, and longitude from -180 through 180.
- Prisma supplies UUID, timestamp, status, boolean, and planning-expiry defaults. Prisma's `@updatedAt` behavior updates applicable timestamps through Prisma Client.

## Engineering decisions

- GoSmart supports registered accounts rather than anonymous-only sessions.
- One active login session per user keeps the assessment scope manageable. Conversations belong to the user, so they survive logout.
- PostgreSQL stores conversation history and agent state, avoiding Redis and server-memory state.
- Confirmed trips and stops are retained for trip history and active navigation. Origins, waypoints, and destinations use the same `Stop` representation.
- Structured routing flags are separate from flexible personal preferences. Personal preference categories remain dynamic rather than encoding destination categories in an enum.
- Conversational preferences should be persisted only after explicit long-term preference intent is detected and the user confirms. Intent detection will be integrated into the existing AI orchestration rather than adding a model call for every message. Users will be able to inspect, edit, and delete saved preferences in settings.
- Evaluation events remain independent of user identity and must not contain raw conversations, precise user locations, credentials, tokens, or password data.

The design was developed collaboratively through an interactive AI-assisted design discussion. The project owner reviewed and approved the scope reduction, original temporary conversation-retention approach, preference-management model, dynamic preference categories, and explicit preference-intent requirement.

## Retention and deferred behavior

The database currently enforces structure, cardinality, referential integrity, uniqueness, enum membership, defaults, and numeric ranges. The following behaviors belong to later application modules:

- Conversations are kept until the user deletes them.
- Expire authentication sessions and implement account lifecycle rules.
- Transition trip and stop statuses consistently and set `completedAt` when appropriate.
- Detect preference intent, request confirmation, and provide preference settings controls.
- Sanitize evaluation fields and establish an operational retention period for evaluation events.

No authentication endpoints, AI orchestration, navigation workflows, preference extraction, or scheduled cleanup jobs are implemented in the database module itself.
