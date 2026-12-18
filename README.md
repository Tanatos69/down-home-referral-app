# Down Home referral app

A mock referral-program website with a house-exterior decorating game.

- Front end: React 19 and Vite, at the repo root (`src/`).
- Server: Express 5 and Postgres, in `server/`. The server owns every balance and rule; the browser only sends intents. In production the database is Supabase Postgres and the server runs as a Vercel Function (`api/index.js`). On your own machine the same SQL runs on PGlite (Postgres in WebAssembly), so there is nothing to install.
- `shared/`: tunable numbers (`game.config.js`) used by both sides.

## Requirements

Node 24 or newer (developed on 26). On this Mac Node comes from nvm, and a fresh shell does not have it, so run this first in every terminal:

```sh
. ~/.nvm/nvm.sh
```

## Setup

```sh
npm install
cp .env.example .env   # then put the Seedream key in ARK_API_KEY. AI is live: every design is made by Seedream
```

`.env` is gitignored. Never commit it.

## Run

```sh
npm run dev:all
```

This starts Vite on <http://localhost:5173> and the API on <http://localhost:3001>. Vite forwards `/api` and `/files` to the server, so the browser only needs the Vite address.

To run them separately: `npm run dev` for the app and `npm --prefix server start` for the server.

Set VITE_FEATURE_YARD=1 to show the yard (e.g. `VITE_FEATURE_YARD=1 npm run dev:all`).

Check the server: <http://localhost:3001/api/health> and <http://localhost:3001/api/me>.

Locally the database is a folder, `server/pgdata/`, created on first start and seeded with the mock member (Frank). A new database starts where Frank has already placed an order: the first two Cottage spots are open and ready for a first design. The demo panel's Reset goes back to that point (or delete the folder to start over). Set `DB_DIR` to keep it somewhere else and `PORT` to use another port. Set `DATABASE_URL` to a Postgres connection string (Supabase's transaction pooler) to use a real Postgres instead; `DB_DIR=memory://` keeps everything in memory.

AI designs cost real credits (about 2 to 3 minutes each, 100 points in the game). A member can make 3 a day; the demo panel's "skip a day" gives 3 more. For a run with no cost (tests, or trying the screens), start the server with `AI_MODE=mock`.

## Test and build

```sh
npm --prefix server test   # server tests (node:test)
npm run build              # production build of the app
npm run lint
```

## Online test link (Vercel + Supabase)

The same code runs online: `vercel.json` sends `/api/*` to one Vercel Function (`api/index.js`, which wraps the Express app), the Vite build is served as static files, the data lives in Supabase Postgres and generated pictures in Vercel Blob. AI jobs run inside `waitUntil` after the request answers (Hobby allows 300 s; a live job times out at 240 s and is refunded). Settings are environment variables, listed in `.env.example`; the ones to set on Vercel are `DATABASE_URL`, `ARK_API_KEY`, `AI_MODE=live`, `DEMO_TOOLS=1`, `AI_GLOBAL_DAILY_CAP`, `DESIGNS_BASE_URL` (the Blob store's address; `BLOB_READ_WRITE_TOKEN` comes with the store) and, at build time, `VITE_FEATURE_YARD=1` and `VITE_DEMO_TOOLS=1`.

The free Supabase plan pauses a project after a week without use; `/api/health` then answers 503 with `database: down` until the project is restored in the Supabase dashboard.

How it is set up (Vercel project `down-home-referral`, Supabase project `down-home-referral`, Blob store `down-home-designs`):

- **Two environments.** Production uses `AI_MODE=live` and holds the Seedream key (`ARK_API_KEY`, sensitive). Preview uses `AI_MODE=mock` and has no key, so preview checks cost nothing. Both use the same Supabase database and Blob store, so press Reset after testing.
- **Database address.** `DATABASE_URL` is the Supabase *transaction pooler* string (port 6543) with the app's own login role, `referral_app.<project ref>`, not the `postgres` user. Copy the host from the Supabase Connect screen: it differs per project (`aws-0`, `aws-1`, `aws-2`), and a wrong one answers "tenant/user not found". Change it with `vercel env add DATABASE_URL -e production,preview --sensitive --force` (the value on stdin), then redeploy, because a variable only reaches new deployments.
- **Deploy.** `vercel deploy` makes a preview, `vercel deploy --prod` makes production. The project is also connected to the GitHub repo, so a push builds a preview and a push to `main` builds production. A project's very first deploy is always production.
- **Checks on a deploy** (add the deployment's address; `vercel curl` gets past Vercel's login): `/api/health` is `{"server":"ok","database":"ok"}`, `/api/me` shows the starter state (350 points), `/api/yard/cottage` lists the scenes, and `/exterior/...` pictures load.
- **Cap.** `AI_GLOBAL_DAILY_CAP=20` live designs a day across everyone who has the link. Everyone shares one member ("Frank").

## Phone demo through a tunnel

To be written in Task 7.2.
