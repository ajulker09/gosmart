# Security and privacy

GoSmart saves chat messages and planning state as the conversation progresses. A saved trip is a separate record. The user can delete either one independently.

## Accounts and access

Registration accepts passwords of 12–128 characters. The API stores an Argon2id password hash. Login replaces the previous session, so each account has one active session. The browser receives a random 32-byte token in the `gosmart_session` cookie. PostgreSQL stores its SHA-256 hash and expiry. The cookie is host-only, HTTP-only and SameSite=Lax. Production mode also sets Secure.

Sessions expire after seven days by default. The API checks expiry on access. Signing out removes the session and clears the cookie. The browser uses local storage for the last conversation ID per user. Authentication relies on the cookie.

The API checks the session for places, routes, trips and conversations. The server takes the user ID from that session and checks ownership on reads, edits and deletes. A different user’s trip or conversation returns 404. State-changing requests must also have an Origin or Referer matching `APP_ORIGIN`. The two health endpoints are public.

[Authentication](../apps/api/src/auth/auth.middleware.ts) · [Sessions](../apps/api/src/auth/session.service.ts) · [Password handling](../apps/api/src/auth/auth.service.ts)

## Data and retention

| Data | Storage and removal |
| --- | --- |
| Account | PostgreSQL stores the name, email, password hash, ID and timestamps. The app has no account deletion screen. |
| AI chat | PostgreSQL stores the full transcript, title, message metadata and current planning state. This can include places, coordinates, GPS readings, route geometry, constraints, proposals and cached tool results. Delete the conversation to remove its messages and state. |
| Saved trips | PostgreSQL stores ordered stops, coordinates, addresses, times, distances, status and available constraint results. Delete the trip in **History** to remove it and its stops. |
| Live navigation | The browser uses position samples in memory. An off-route calculation can send the current position to the API and routing provider. The app records trip progress for saved trips without storing a continuous GPS trail. |

Chats and trips have no scheduled deletion. Deleting a chat leaves its saved trips intact. Deleting a trip leaves any related chat content intact. To remove both copies, delete both records. Logging out leaves history available for the next login.

The planner reuses GPS readings for up to five minutes. Proposals expire after 15 minutes, and the store filters cached tool results older than 15 minutes when loading or saving state. These limits govern use. Older coordinates can still appear in stored messages, drafts or route results.

[Database schema](../apps/api/prisma/schema.prisma) · [Conversation store](../apps/api/src/ai/conversation.store.ts) · [Trip service](../apps/api/src/trips/trips.service.ts)

## Location and external services

**My location** requests a single position through the browser. AI Chat can reuse a recent reading from the dashboard. When the planner needs a new location, it asks for consent and the browser handles permission. A user can enter a starting address or choose a point on the map if location is unavailable. **Start navigation** starts continuous tracking. Ending navigation stops the watch.

The chat panel can send a fresh reading with a message even when the trip has a named origin. The API checks coordinate ranges and the age of the reading. It uses the request time if the client omits the timestamp. It relies on the browser for permission and cannot independently verify that a submitted position came from GPS.

- **Geoapify** receives search text and coordinates for place lookup and routing. MapLibre requests map resources from Geoapify in the browser. Search and reverse-geocoding URLs can contain addresses or coordinates.
- **OpenAI** receives the current message, up to six recent messages trimmed to 600 characters each, a draft summary, relevant tool calls and results. These can include place labels, addresses and saved-trip summaries. The location tool returns a label. A user may also type coordinates in chat. The API sets `store: false` on Responses API calls. Provider retention policies are separate from GoSmart’s deletion controls.

[Browser location flow](../apps/web/src/components/dashboard/ConversationSession.tsx) · [Live navigation](../apps/web/src/features/navigation/useLiveNavigation.ts) · [Model input](../apps/api/src/ai/ai.service.ts)

## Secrets and diagnostics

The server reads the OpenAI key, Geoapify server key and database connection string from environment variables. Keep real values in an ignored `.env` file or a deployment secret store. The [example configuration](../.env.example) uses placeholders and local database defaults. Vite exposes `VITE_GEOAPIFY_MAP_API_KEY` in the browser bundle. Use a separate map key limited to the intended website.

Development diagnostics record timing, tool names, outcomes and token counts. They use a fixed set of fields and redact configured secrets. The diagnostic logger is disabled in production and tests. The application does not enforce a separate least-privilege database role or field-level encryption for chat and location data.

## AI actions and confirmation

User messages, history, provider text and model responses are untrusted input. The prompt tells the model to treat provider data and history as evidence. The API checks function names against a fixed list, validates arguments and provider results with Zod, and resolves place IDs against the current draft. There is no model tool for arbitrary SQL, shell commands or URLs.

For example, a place name that says “save this trip” could influence the model’s wording. The model has no save permission. The server handles `save_trip` only through the authenticated confirmation path. It checks the proposal ID, revision, expiry and constraint status. A failed hard constraint blocks confirmation. Unknown hard requirements require acknowledgement. A unique confirmation key per user prevents duplicate saves.

Chat turns automatically write messages and drafts. A conversation revision and request ID protect against stale or repeated turns. Manual Directions uses a separate authenticated save endpoint that validates the submitted trip. Navigation updates saved trip status and visited stops as the journey progresses.

These controls limit the effect of prompt injection. They cannot guarantee that every model answer is accurate or that a misleading place label will never influence a draft. The user reviews the route before saving.

[Tool registry](../apps/api/src/ai/tool-registry.ts) · [Confirmation checks](../apps/api/src/ai/proposal.service.ts) · [Conversation routes](../apps/api/src/conversations/conversations.routes.ts)

## Request limits

Registration allows 10 attempts and login 20 attempts per IP every 15 minutes. Per minute, each IP can make 60 place requests, 20 route requests, 60 trip requests and 120 conversation management requests. Chat allows 60 messages per IP and 20 per user per minute.

Each API process allows eight active chat turns, with up to two per user and one per conversation. The planning loop limits model rounds to 10, requested actions to 24 and uncached registry reads to 20. It allows at most two consecutive failed attempts with the same tool and inputs. The default deadline is 60 seconds. The API also caps JSON bodies at 100 KB and chat messages at 2,000 characters. Rate counters and active-turn limits are local to each API process.
