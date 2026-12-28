# AI assistance during development

> Historical record through `8daaccc`. I updated the wording to clarify my role. See [my current disclosure](../ai-usage.md) and the [archive index](README.md).

I used OpenAI Codex to help implement my designs. I made the product and engineering decisions, tested the application manually and directed the fixes. This log describes where I used assistance at each stage.

## Foundation and navigation

I designed the database, its relationships and the rules for storing conversations, trips and preferences. Codex helped me set up the workspaces, implement the Prisma schema and migrations, and build the authentication and health endpoints.

I used Codex to help implement the dashboard, MapLibre integration, browser location controls, Geoapify searches and routing. It also helped with saved trips, navigation progress, camera behaviour, arrival detection and the wrong-turn simulator. I used automated tests and Chrome checks to verify those changes.

## Early AI planning and Stage 13

I defined the trip requirements and the rules for asking questions, resolving places and confirming proposals. Codex helped me implement intent extraction, the earlier execution plans, the constraint engine and route comparisons.

I used Codex to profile the planner, reproduce slow requests, implement the shared deadline and show progress in the browser. It helped me test clarification choices and document the results.

## Native tool calling and persistent conversations

I designed the move to iterative tool calling. I defined the conversation state, the context sent to the model and the rules for continuing after a question. I chose to store conversations in PostgreSQL and keep saved trips separate.

I used Codex to implement the new tool loop, conversation schema, API and dashboard changes. It helped me test conversation isolation, recovery after a restart and preview cleanup.

## Reliability fixes

My manual tests exposed distant business suggestions, repeated questions, stale previews and planning that stopped too early. I directed the fixes. Codex helped trace the calls, implement the checks and add regression tests for GPS consent, geographic filtering, visit estimates, deadlines and route completion.

I used isolated PostgreSQL for automated testing. Separate Chrome checks used live OpenAI and Geoapify with emulated GPS, including a local timezone check in Sydney. The [evaluation report](../EVALUATION_REPORT.md) distinguishes these methods.
