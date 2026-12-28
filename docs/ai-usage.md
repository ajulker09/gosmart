# AI assistance

OpenAI Codex assisted with development, testing and documentation. GoSmart also uses the OpenAI Responses API at runtime to plan journeys. These are separate uses of AI.

- **Design.** The project owner reviewed and approved the database scope, the original conversation retention approach and the rules for explicit preferences. The design discussion included AI assistance. Later work moved conversation state into PostgreSQL.
- **Implementation.** AI assistance covered the project setup, authentication, database schema, dashboard, mapping, live navigation, saved trips and the conversational planner. It also supported the switch to native tool calls and the introduction of persistent chats.
- **Verification.** AI assistance covered test fixtures, regression tests, live browser checks with synthetic accounts and emulated GPS, and investigation of failures involving consent, remote place results, visit estimates and route completion.
- **Documentation.** AI agents drafted the architecture, security and evaluation notes in parallel. The lead agent checked them against the source, Git history, assessment and recorded results.

The [original development log](archive/ai-usage.md) gives the stage-by-stage record. The project owner is responsible for reviewing the submission and confirming personal contributions.
