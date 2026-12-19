# GoSmart

GoSmart is an agentic AI-powered navigation web application. This repository currently contains only the project foundation: a React frontend, an Express API, and shared TypeScript contracts. AI, maps, authentication, and database connectivity are intentionally not implemented yet.

## Prerequisites

- Node.js 24 or newer (developed with 25.2.0)
- npm 11 or newer (developed with 11.6.2)

Docker is not needed for this module.

## Setup

From the repository root:

```bash
npm install
cp .env.example .env
npm run dev
```

The environment file is optional while using the default ports. Both development servers read the root file when it is present. Open `http://localhost:5173`. The page should report that the backend is connected. The API health endpoint is available directly at `http://localhost:3001/api/health`.

The Vite development server forwards browser requests beginning with `/api` to Express. This avoids cross-origin configuration during local development and gives the frontend a stable relative API URL.

## Commands

```bash
npm run dev        # Run the API and frontend together with file watching
npm run typecheck  # Type-check all TypeScript projects
npm run build      # Build shared contracts, API, and frontend
npm run start -w @gosmart/api  # Run the already-built API
```

Production output is written to each workspace's `dist` directory. Vite's `preview` command only previews the frontend build; production deployment and API routing are future concerns.

## Workspaces

- `apps/web` — React user interface, built by Vite and styled with Tailwind CSS
- `apps/api` — Express HTTP API
- `packages/shared` — types shared across application boundaries
- `docs` — architectural decisions and development documentation

See [docs/decisions.md](docs/decisions.md) for why the foundation is structured this way.
