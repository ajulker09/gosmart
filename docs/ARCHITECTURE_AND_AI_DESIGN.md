# GoSmart architecture and AI design

GoSmart turns a travel request into a route the user can review. OpenAI interprets the request and chooses the next action. Express checks the action, gets places and driving routes from Geoapify, and calculates the arrival time. The user decides whether to save the trip and when to start navigation.

## 1. System architecture

```mermaid
flowchart LR
    GPS["Browser geolocation"] --> UI["React dashboard"]
    UI --> Map["MapLibre GL JS"]
    Map --> Tiles["Geoapify map tiles"]
    UI <-->|"REST and chat progress"| API["Node.js and Express"]
    API <--> DB[("PostgreSQL through Prisma")]
    API <--> Planner["Trip planner and constraint checks"]
    Planner <--> Model["OpenAI Responses API"]
    Planner <--> Adapters["Place and route adapters"]
    API <--> Adapters
    Adapters <--> Geo["Geoapify geocoding, Places and routing"]
```

- **Browser.** React displays Directions, AI Chat and History. MapLibre draws the route, markers and remaining journey. After **Start navigation**, the browser follows position updates and refreshes the ETA. Three consecutive readings beyond the larger of 60 metres and the reported accuracy trigger a recalculation, subject to a 20-second cooldown. The new route skips visited stops. [Navigation code](../apps/web/src/features/navigation/useLiveNavigation.ts)
- **API.** Express handles sessions, ownership, input checks and provider calls. Manual Directions and AI Chat share the same place and route services. The adapters convert provider responses into GoSmart's own types. [API entry point](../apps/api/src/app.ts) · [Shared types](../packages/shared/src/index.ts)
- **Database.** A user can have one active session and many conversations and trips. Each conversation has ordered messages and one versioned JSON state. A saved trip has ordered stops, status, totals and optional constraint results. Deleting a conversation leaves saved trips intact. The schema also defines routing flags, personal preferences, a legacy planning session and evaluation events for latency, tokens and cost. These tables are unused in the current planning flow. [Prisma schema](../apps/api/prisma/schema.prisma) · [Database diagram](archive/database-design.md#entity-relationship-diagram)

### REST example

The browser sends the session cookie and an origin matching `APP_ORIGIN` with state-changing requests. This example uses the mocked route in the [API integration test](../apps/api/test/routes.integration.test.ts).

`POST /api/routes/compute`

```json
{
  "origin": {"latitude": 47.5724, "longitude": -52.7322},
  "destination": {"latitude": 47.5618, "longitude": -52.7544},
  "waypoints": []
}
```

The server checks coordinate ranges and accepts up to eight intermediate stops. Invalid input returns HTTP 400. The example response below is shortened to show the main fields. Each leg also contains distance, duration and instructions.

```json
{
  "route": {
    "distanceMeters": 4100,
    "durationSeconds": 600,
    "geometry": {
      "type": "MultiLineString",
      "coordinates": [[[-52.7322, 47.5724], [-52.7544, 47.5618]]]
    }
  }
}
```

## 2. Capability A — conversational trip planning

```mermaid
flowchart TD
    A["User message, choice or GPS response"] --> B["Check session, owner and conversation revision"]
    B --> C["Load draft and apply any stored choice"]
    C --> D["Send context and available functions to OpenAI"]
    D --> E{"Model response"}
    E -->|"Tool call"| F["Validate name, arguments and permissions"]
    F --> G["Execute tool or return a safe error"]
    G -->|"Result with call ID"| D
    G -->|"Question or proposal"| H
    E -->|"Text only"| H["Check draft and complete missing planning steps"]
    H -->|"General conversation"| R["Return a chat reply"]
    H -->|"Missing choice or location"| I["Save pending question and show options"]
    I -->|"Reply or browser location"| A
    H -->|"Verified route"| J["Store proposal and display map preview"]
    H -->|"Failure"| K["Retry or use manual Directions"]
    J -->|"User confirms"| L["Check proposal and save trip"]
```

The browser posts to `/api/conversations/:id/messages` with a unique request ID and the expected conversation revision. The server writes the updated state and messages together. A repeated ID or stale revision returns HTTP 409. The browser receives progress updates as newline-delimited JSON. [Conversation routes](../apps/api/src/conversations/conversations.routes.ts) · [State store](../apps/api/src/ai/conversation.store.ts)

**Context.** The draft holds the origin, destination, ordered stops, requirements and candidates. Conversation state also holds the pending question, choices, GPS and route evidence. Stable stop IDs let a user replace one stop without losing the others. Changes clear dependent routes and proposals. A button or a matching typed answer can reuse stored candidates. When GPS is needed, the browser asks for permission after chat consent. The server can reuse a reading for five minutes. Denial leads to a starting-address question.

**Model and prompt.** The [OpenAI adapter](../apps/api/src/ai/ai.service.ts) uses prompt version `native-2`. It sends the latest message, up to six recent messages of 600 characters each, a draft summary and the previous tool results. Instructions tell the model to preserve requirements, treat provider text as untrusted and clarify genuine ambiguity. Available functions change with the draft. A new navigation request can require `update_trip` first.

The [environment example](../.env.example) selects `gpt-5.4-mini`. The model is configurable through `OPENAI_MODEL`. The adapter allows parallel calls, caps output at 1,500 tokens, sets `store: false` and disables SDK retries. Reasoning effort is optional. Function parameters come from Zod schemas converted to JSON Schema. OpenAI strict mode is off, so the server validates arguments again before execution.

| Functions | What the server does |
| --- | --- |
| `update_trip` | Applies checked edits and hard or soft constraints to a copy of the draft. |
| `get_current_location`, `get_current_time` | Uses fresh GPS or requests location, and reads the clock and trip timezone. |
| `geocode_place`, `search_nearby_places`, `search_along_route` | Resolves a field ID using verified provider data. Nearby searches expand from 5 to 20 to 50 km. Along-route searches sample three points and compare up to three candidate drives. |
| `compute_route`, `estimate_stop_duration` | Uses selected coordinates to calculate the drive or direct baseline. Uses a stated visit time or a labelled estimate. |
| `evaluate_constraints`, `compare_alternatives` | Calculates feasibility and compares permitted options. |
| `list_trips`, `get_trip` | Reads summaries belonging to the signed-in user. |
| `ask_user`, `present_trip` | Asks a focused question or presents a checked proposal. |

For example, `update_trip` accepts an array of edits. A replacement uses `set`, an existing stop ID and a place query. A lookup accepts the field ID alone. The server obtains coordinates from the selected provider result or GPS. [Draft validation](../apps/api/src/ai/draft.ts)

The [chat loop](../apps/api/src/ai/ai-chat.service.ts) sends intermediate tool results back with their call IDs. A failed call can lead to a corrected action. If the model stops after resolving the places, the backend can finish routing and evaluation. The loop allows ten model rounds, 24 requested actions and 20 uncached registry calls. Failed lookups allow two attempts per input. Cancellation or timeout stops work. Directions remains available for manual entry.

## 3. Data flow and trust boundaries

```mermaid
flowchart LR
    subgraph Client["Browser boundary"]
        User["User text, options and GPS"]
        Confirm["Explicit confirmation"]
    end
    subgraph Server["Express boundary"]
        Gate["Session, owner, origin and schema checks"]
        Loop["Planner and draft"]
        Tools["Allowed tools and argument checks"]
        Check["Validate locations, routes and constraints"]
        Save["Check proposal ID, revision and expiry"]
    end
    subgraph External["External services"]
        AI["OpenAI"]
        Maps["Geoapify"]
    end
    User --> Gate --> Loop
    Loop -->|"Context and tool definitions"| AI
    AI -->|"Untrusted calls"| Tools
    Tools -->|"Bounded queries"| Maps
    Tools -->|"Draft edits and local checks"| Check
    Maps -->|"Untrusted results"| Check
    Check -->|"Verified facts"| Loop
    Loop -->|"Question or preview"| User
    Confirm --> Approval["Authenticated confirmation endpoint"]
    Approval --> Save
    Save --> DB[("PostgreSQL")]
    Loop <-->|"Conversation state"| DB
```

The model gets field IDs and summaries. The server supplies coordinates from the draft, checks provider data and filters distant candidates, including cached results. Text in a place name cannot grant permission to call a tool. The model has no database or arbitrary URL interface. The public map key is separate from the private API keys.

The [tool registry](../apps/api/src/ai/tool-registry.ts) keeps `save_trip` outside the model's functions. The [confirmation endpoint](../apps/api/src/ai/proposal.service.ts) checks ownership, proposal ID, revision, expiry and feasibility. A unique confirmation key prevents duplicate trips. A preview expires after 15 minutes.

## 4. Capability B — constraints and route choices

The [constraint engine](../apps/api/src/ai/constraint-engine.ts) adds driving, visit and waiting times to the departure time. It compares the result with the deadline and measures extra driving distance and time against a direct route. For example, a nine-minute drive plus estimated visits of 20 and 10 minutes gives a 39-minute trip. The app labels estimates and uses the trip timezone when available.

Hard requirements determine feasibility. A violation blocks confirmation. Missing evidence for a hard requirement needs explicit acknowledgement. The engine checks stop order, visit duration, deadlines, detours and fuel range. Budget, accessibility and opening hours depend on available evidence.

The [ranking code](../apps/api/src/ai/route-optimizer.ts) compares feasibility first, then supported preferences such as driving time, distance and detour. It keeps the requested route visible and can offer alternatives. Reordering requires permission. Search is limited to a few options and does not guarantee the best possible route.

**Limits.** There is no live traffic model, comprehensive price feed or dedicated optimization for fuel use, charging type, scenic routes or fewest stops. The model can miss a requirement. Provider data may be incomplete and time display can fall back to UTC. Chat changes wait until active navigation ends before updating the map.

## 5. Performance and cost

Earlier live Chrome runs used OpenAI, Geoapify and emulated GPS. These are individual observations from earlier builds. Browser time includes transport and rendering. Token counts come from the server.

| Journey | Browser time | Total tokens |
| --- | ---: | ---: |
| Toronto City Hall to CN Tower | 8.166 s | 3,223 |
| Current location to nearest coffee, including GPS continuation | 14.122 s | 7,369 |
| Along-route coffee with a deadline conflict | 17.409 s | 10,964 |
| Choosing the stored alternative | 0.499 s | 0 |

In a separate run of 11 completed turns, the median was 6.2 seconds and two exceeded the 10-second target. The default request deadline is 60 seconds. A consent exchange can span multiple requests. [Browser measurements](archive/AI_OVERHAUL_REPORT.md) · [Persistence measurements](archive/CONVERSATION_PERSISTENCE_REPORT.md)

The browser runs in the table used `gpt-6-luna`. The app did not report a dollar amount for that model. A separate [earlier benchmark](archive/STAGE_13_PERFORMANCE_RELIABILITY_REPORT.md) estimated an average of **US$0.00244 per request** over four requests with `gpt-5.4-mini` and the previous planner. The [development logger](../apps/api/src/conversations/conversations.routes.ts) uses US$0.75 per million input tokens and US$4.50 per million output tokens for that model. This estimate excludes map fees and hosting. It is not a bill or a cost measurement for the current planner.

## 6. Possible extensions

These are design options for the remaining assessment capabilities.

| Capability | How it could fit |
| --- | --- |
| C · Voice | Add speech input and output around the chat loop. Allow interruption, clarify noisy input and keep touch controls and confirmation. |
| D · Personalization | Store only explicit preferences separately from chats. Show which ones apply and allow editing and deletion. |
| E · Predictive ETA | Combine provider time, progress and traffic evidence into a range. Explain uncertainty and label simulated training data. |
| F · Disruptions | Check dated alerts against the route. Show the source, expected delay and a separate reroute proposal. |
| G · Images | Extract a possible sign or entrance from a photo. Ask for confirmation and defer to verified road rules. |
| H · Local knowledge | Retrieve dated, curated notes with source links. Ignore embedded commands and abstain when evidence is stale. |
| I · Evaluation | Record redacted outcomes, tool accuracy, clarification quality, latency and cost. Run a small regression set on each change. |
| J · Security | Add adversarial place-description tests, restricted database roles and checks that injected text cannot trigger a write or disclose location. |
