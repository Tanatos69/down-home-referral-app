# Down Home referral app

A mock referral-program website with a house-exterior decorating game.

- Front end: React 19 and Vite, at the repo root (`src/`).
- Server: Express 5 and SQLite (`node:sqlite`), in `server/`. The server owns every balance and rule; the browser only sends intents.
- `shared/`: tunable numbers (`game.config.js`) used by both sides.

## Requirements

Node 24 or newer (developed on 26). On this Mac Node comes from nvm, and a fresh shell does not have it, so run this first in every terminal:

```sh
. ~/.nvm/nvm.sh
```

## Setup

```sh
npm install
npm --prefix server install
cp .env.example .env   # optional: only needed for live AI (AI_MODE=live)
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

The database is `server/data.db`, created on first start and seeded with the mock member (Frank). Delete the file to start over. Set `DB_FILE` to use another file and `PORT` to use another port.

## Test and build

```sh
npm --prefix server test   # server tests (node:test)
npm run build              # production build of the app
npm run lint
```

## Phone demo through a tunnel

To be written in Task 7.2.
