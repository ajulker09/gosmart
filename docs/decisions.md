# Engineering decisions

These choices describe the application at `8daaccc`. The [full decision log](archive/decisions.md) records the earlier designs and why they changed.

## Application boundaries

The browser handles interaction, location permission, map rendering and live guidance. Express handles authentication, planning, provider calls and writes. Shared TypeScript types keep the two workspaces in agreement. Runtime checks still validate input because types alone cannot verify an HTTP request.

Vite forwards local API requests to Express. The map can load public tiles directly. Geocoding and routing use a separate server credential. Provider adapters translate Geoapify results into the same location and route types used by Directions and AI Chat.

## Conversation and trip state

The earlier planner asked a model to produce a complete execution graph. The current planner uses native function calls and returns results to the model after each step. This lets the model adjust when a lookup fails. Extra model calls can increase response time. The server limits the work and can finish an actionable route when the model stops early.

PostgreSQL stores the transcript separately from the current draft. Each turn commits both in one transaction. A revision check prevents an older turn from overwriting a newer one. A request ID detects duplicate submissions. This adds a database read and write per turn and lets a chat survive an API restart.

A preview is temporary. Confirming it saves a separate trip. The unique confirmation key prevents duplicate saves. A rejected preview restores any previously displayed saved trip. While navigation is active, the dashboard defers chat-driven changes to the map.

## Location and route evidence

The server can reuse a recent GPS reading for five minutes. This reduces repeated prompts. It also means a conversation can retain precise location data until deletion. A named starting point takes precedence. The [privacy note](SECURITY_AND_PRIVACY.md) explains deletion and retention.

A proximity hint alone can return a distant namesake. The planner checks the actual radius, including cached results. It uses verified route geometry for along-route searches and checks driving detours against the original journey. Sampling a few points keeps calls bounded and can miss a better option.

Visit durations are explicit or labelled estimates. The constraint engine uses provider driving times and checks the user's limits. A missing price or accessibility fact remains unknown. The user must acknowledge unknown hard requirements before confirming.

## Navigation and testing

The browser waits for three consecutive readings beyond the larger of 60 metres and reported accuracy before requesting a reroute. A 20-second cooldown reduces repeated requests. The simulator uses connected roads from the provider. A point ahead can discourage an immediate reversal without becoming a user stop. [Wrong-turn observations](archive/testing.md)

The backend suite uses a real, isolated PostgreSQL database. Controlled provider and model responses make failure cases repeatable. Separate live browser runs exercise map rendering and provider behavior. [Evaluation report](EVALUATION_REPORT.md)
