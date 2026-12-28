# GoSmart

GoSmart is a web app for planning and following driving trips. Enter addresses in **Directions** or describe a trip in **AI Chat**. The app finds places, draws the route, estimates arrival time and checks your requirements. You review the proposal before saving it or starting navigation.

## Run locally

Use Node.js 24 or later, npm 11 or later, Docker with Compose and a modern browser with WebGL. You need a Geoapify account for maps, places and routing, and an OpenAI API key for chat. Start Docker and clone the `main` branch. If you already have the repository, start with the copy command.

```bash
git clone --branch main https://github.com/ajulker09/gosmart.git
cd gosmart
cp .env.example .env
```

Edit `.env` before continuing. Keep the development database defaults for a local install. Use separate Geoapify keys for the browser and server. The browser key is visible to visitors, so restrict it to your site. Keep server keys private.

| Setting | Purpose |
| --- | --- |
| `VITE_GEOAPIFY_MAP_API_KEY` | Public map key for the Geoapify style and tiles. Allow the local frontend origin. |
| `GEOAPIFY_API_KEY` | Private server key for geocoding, Places and driving routes. |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Private key and model supporting the Responses API and function calling. The example uses `gpt-5.4-mini`. |
| `OPENAI_REASONING_EFFORT` | Optional. Leave unset for the model default. |
| `AI_PLANNING_TIMEOUT_MS`, `OPENAI_TIMEOUT_MS` | Overall planning and individual model call limits. Both default to 60,000 ms. |
| `PORT`, `API_PROXY_TARGET`, `APP_ORIGIN` | Express port, Vite proxy target and trusted browser origin. Defaults use ports 3001 and 5173. |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `DATABASE_URL` | Local PostgreSQL settings. Keep the URL consistent with the database settings. |
| `TEST_DATABASE_URL` | Separate test database on port 5433. Its name must end in `_test`. |
| `SESSION_LIFETIME_SECONDS` | Login duration. The default is seven days. |

The [example configuration](.env.example) contains local placeholders. Keep `.env` out of Git. Restart the servers after changing keys.

```bash
npm ci
npm run build --workspace @gosmart/shared
docker compose up -d --wait postgres
npm exec -w @gosmart/api -- prisma migrate deploy
npm run dev
```

The shared build creates the files that both apps import. Open `http://localhost:5173/register`, create an account with a password of at least 12 characters and open the dashboard. Vite forwards `/api` to Express. To check the database, run `curl --fail http://localhost:3001/api/health/db` in another terminal.

Stop the servers with Ctrl+C and run `docker compose stop postgres`. The named volume keeps your development data.

## Try a trip

1. In **AI Chat**, type “Take me to the mall and stop for gas.” Answer the location question if prompted, then choose from the verified places. You can also type a starting address.
2. Review the route, total time, estimated visits and conflicts. Use **Confirm trip** to save or **Reject** to clear the preview. If chat fails, use **Directions**.
3. Choose **Start navigation** for live position updates, remaining distance, ETA and instructions. The app recalculates after sustained deviation. **End navigation** stops tracking.
4. In development, enable the driving simulator before starting navigation. Use **Simulate wrong turn** to exercise rerouting without driving. A suitable branch depends on the road geometry.
5. Use **History** to reopen or delete saved trips. Use the chat title to switch, rename or delete conversations. Chats and saved trips are separate records.

**Directions** supports up to eight intermediate stops in the order you choose. Use **My location** for a single GPS reading or **Choose origin** to pick a point on the map. Browser geolocation requires localhost or HTTPS.

## Advanced AI capabilities

**A · Trip planning.** OpenAI chooses the next function based on the draft and previous results. The API checks each action, gets places and routes, and asks for clarification when needed. Failed calls can lead to corrected requests. The model cannot save a trip.

**B · Constraints and route choices.** The server calculates arrival times, visit durations and detours. It checks hard requirements and ranks a limited set of alternatives using preferences such as shorter driving time or distance. A violated hard requirement blocks confirmation. Missing evidence is shown as unknown. The app does not optimize for every objective in the assessment.

## Acceptance scenarios

- **Ambiguous mall and fuel stop.** The recorded mall-and-gas run offered nearby choices before routing. A later native-tool journey used a typed mall name and selectable coffee and fuel stops.
- **Constraint conflict.** The native planner compared two coffee stops against a deadline. Both missed it, and choosing the second retained the conflict. An earlier gas, pharmacy and coffee trial showed the 20-minute deadline was impossible. That trial was partial because the record did not show the offered alternatives.
- **Provider failure.** A controlled route timeout led to a successful retry with the same endpoints. The web test for an AI timeout retained the typed request and offered manual Directions.

The [evaluation report](docs/EVALUATION_REPORT.md) separates browser observations, automated checks and unexecuted cases.

## Technology and tests

React, TypeScript, Vite and Tailwind CSS power the dashboard. MapLibre GL JS renders the map. Node.js and Express run the API, with Prisma and PostgreSQL 17 for storage. OpenAI provides function calling and Geoapify provides maps, places and routes. Shared types live in `packages/shared`.

```bash
npm test
npm run typecheck
npm run build
```

The API suite uses isolated PostgreSQL and the web suite uses jsdom. The runner starts and migrates the test database, clears test data between cases and stops the service afterward. Automated tests control model, mapping and GPS responses. Run `npm run test:api` or `npm run test:web` for one suite.

The recorded run at `8daaccc` passed 168 API tests and 79 web tests. Type checking and the production build passed. Live checks used emulated GPS. Some AI turns exceeded the ten-second target.

## My contributions and AI tools

- **Architecture.** I designed the database structure, relationships and persistence approach. I decided how the frontend, backend and AI layer work together.
- **Trip planning.** I designed the move from upfront plans to iterative tool calling. I defined what each conversation remembers, when the assistant asks for clarification and how it uses the answer. I decided which choices the model makes and which calculations the backend performs, including how to check constraints, explain conflicts and offer alternatives.
- **Testing and review.** I tested the app manually, identified problems with distant search results and unfinished routes, and directed the fixes. I reviewed implementation decisions and recorded the final demonstration.
- **AI assistance.** I used OpenAI Codex to help write code, implement my designs, debug problems, run automated tests and prepare documentation. [How I used Codex](docs/ai-usage.md)

## Documentation

- [Architecture and AI design](docs/ARCHITECTURE_AND_AI_DESIGN.md) — diagrams, tools, constraints, performance and future designs.
- [Security and privacy](docs/SECURITY_AND_PRIVACY.md) — access, location data, retention and deletion.
- [Evaluation report](docs/EVALUATION_REPORT.md) — inputs, outcomes and verification methods.
- [Engineering decisions](docs/decisions.md) — trade-offs behind the current implementation.
- [Development archive](docs/archive/README.md) — historical reports, testing notes, database design and progress records.
