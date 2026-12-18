# Supabase + Vercel Port Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the referral decorating game (through Phase 4, live Seedream AI) online at one shareable link that Frank's boss can test, without losing any game rule.

**Architecture:** The Express app stays. It runs as one Vercel Function (`api/index.js`) behind a rewrite, next to the static Vite build. The data layer changes from synchronous `node:sqlite` to an async Postgres adapter (`pg` against Supabase in production, PGlite for local runs and tests, so one SQL dialect everywhere). AI jobs run inside `waitUntil` after the POST answers. Generated pictures go to Vercel Blob instead of the local disk.

**Tech Stack:** Node 26 (nvm), Express 5, `pg`, `@electric-sql/pglite`, `@vercel/functions`, `@vercel/blob`, `sharp`, Vite 8 + React 19, Supabase Postgres, Vercel Hobby.

**Spec:** The "Design decisions" section below, agreed with Frank on 2026-12-18 in conversation (Vercel + Supabase chosen, Supabase project created). No separate spec file.

## Design decisions (agreed or my call)

- Agreed: Vercel Functions run the Express server; Supabase Postgres holds the data; Vercel Blob holds AI pictures; AI jobs use `waitUntil` (Hobby max 300 s, live job limit stays 240 s).
- Agreed: new Supabase project `down-home-referral`, ref `izpbqiydzgbzjdflsczl`, us-east-1, ACTIVE_HEALTHY. It is the only project this work may touch.
- My call: one SQL dialect everywhere. Local dev with no `DATABASE_URL` uses PGlite saved in `server/pgdata/`; tests use in-memory PGlite. `node:sqlite` is removed. Frank's old `server/data.db` is left alone and unused.
- My call: keep the call shape `db.prepare(sql).get/all/run(...params)` and `?` placeholders, but each call returns a Promise. This keeps the port mechanical: add `async`/`await`, change SQL dialect bits.
- My call: transactions join automatically through `AsyncLocalStorage`. `transaction(db, fn)` takes a function with no argument; every `db.*` call made inside it, even through the outer `db` variable, runs on the transaction's connection. A nested `transaction` just runs `fn` (as before).
- My call: timestamps stay TEXT `YYYY-MM-DD HH:MM:SS` in UTC, so every string comparison and `isoTime` is unchanged. Flag columns stay integer 0/1.
- My call: for the public link the global AI cap is `AI_GLOBAL_DAILY_CAP=20` (env override of `AI_RULES.globalDailyCap`, 200 in config).
- My call: money-moving writes lock the member's row first (`lockUser`), because Postgres lets two requests run at once and SQLite never did.

**Non-goals:** per-visitor members (everyone who opens the link shares the one member "Frank"); an access code on the link; moving old data from `data.db`; changing any game rule, number or screen.

## Global Constraints

- Branch `supabase-port`, started from `exterior-game` (HEAD `80431ce`). Merge to `main` only after Task 10.
- Commit messages: plain text only. Never add `Co-Authored-By` or any Claude/Anthropic line (Frank's standing rule, overrides defaults). Commit identity stays `Tanatos69 <87759057+Tanatos69@users.noreply.github.com>`.
- Never read or print `.env`, the Seedream key (`ARK_API_KEY`) or the database password. Append one line to `.env` with `printf`/`sed`; send secrets to Vercel without echoing them.
- Every automated check of mine runs with `AI_MODE=mock`, on scratch ports (API 3101, web 5273) and a scratch database. Frank's dev servers on 5173 and 3001 are his: never stop them. Only stop processes I started, by pid.
- Tests run on PGlite only. No test may need the network or `DATABASE_URL`.
- Tasks 2 to 5 are each gated by their own test files. The whole server suite stays red until Task 6, because modules not yet converted import the converted ones. Do not "fix" that with compatibility shims.
- Mechanical work (converting test files, adding `await`) may go to cheap subagents (Frank's standing preference); each gets one file, the conversion rules from Task 2 Step 1, and must run that file's tests before reporting.
- The repo stays private. Do not push, create Vercel resources, copy the Seedream key into Vercel or make the link public until Frank has said yes to that step (Task 9 asks once, in one message).
- `vercel.json` `maxDuration` is 300 (Hobby maximum); `AI_RULES.liveTimeoutMs` stays 240000 so a job fails and refunds before the function is killed.
- Do not touch Supabase projects `caleyma-erp`, `ge-proyectos`, `ConectaGE`, or Vercel projects `keystory`, `keystory-q8sy`, `ge-proyectos`, `business-management-sys-web`.
- Vercel team id `team_HGGyyajni3UybgLOWhv3drey` (slug `franciscopx4-3175s-projects`).
- Express 5 passes rejected promises from async route handlers to `gameErrorHandler`; routes need no try/catch.

## Review Focus

1. Same member sends two "create design" requests at once (double click, two tabs): one job, one hold, the other gets `JOB_ACTIVE` (409). Pinned in Task 5 (PGlite serial run) and Task 8 (real Postgres, mock AI).
2. The function dies mid-job: the job stays `painting` with points held; the next poll after the job timeout fails it and refunds. Pinned in Task 5 (`recoverStaleJobs` ported test).
3. Visitor opens the link while the free Supabase project is paused: `/api/health` answers 503 `{ server: 'ok', database: 'down' }` at once instead of hanging. Pinned in Task 6.
4. First requests after a deploy hit an empty database at the same time: schema and starter order are applied once (no double starter blooms). Pinned in Task 6.
5. Demo Reset pressed while a job runs: the job ends quietly, no hold left active, no crash. Pinned in Task 5 (ported reset test).

---

### Task 1: Dependencies, Postgres schema and the async db adapter

**Files:**
- Modify: `package.json` (root), `server/package.json`, `.gitignore`
- Rewrite: `server/db/schema.sql`, `server/db/index.js`
- Create: `server/db/placeholders.js`, `server/db/drivers/pg.js`, `server/db/drivers/pglite.js`
- Test: `server/test/db.test.js` (rewrite), `server/test/db-adapter.test.js` (new)

**Interfaces:**
- Produces (used by every later task):
  - `openDb(target?: string): Promise<Db>`. `':memory:'` gives in-memory PGlite. No argument: `DATABASE_URL` set gives a `pg` Pool, else PGlite saved in `process.env.DB_DIR ?? server/pgdata` (`DB_DIR=memory://` means in memory). Applies `schema.sql` (one `exec`), seeds the member in a transaction.
  - `Db = { prepare(sql): { get(...p): Promise<Row|undefined>, all(...p): Promise<Row[]>, run(...p): Promise<{ changes: number }> }, exec(sql): Promise<void>, close(): Promise<void> }`. Rows are plain objects. `count(*)` and `sum(...)` come back as JS numbers. `undefined` parameters are sent as null.
  - `transaction<T>(db: Db, fn: () => Promise<T>): Promise<T>`.
  - `resetSeedUser(db): Promise<void>`, `PER_USER_TABLES` (unchanged list), `toPositional(sql: string): string` in `placeholders.js`.
  - Schema additions: `seq bigint generated always as identity` on `ai_jobs` and `owned_designs` (replaces sqlite `rowid` ordering); `ai_designs.id`, `points_ledger.id` etc. are `integer generated by default as identity primary key`; every table has `alter table ... enable row level security`.

- [ ] **Step 1: Branch and dependencies.** `git switch -c supabase-port`. In root `package.json` add dependencies `express ^5.3.0`, `pg`, `@electric-sql/pglite`, `@vercel/functions`, `@vercel/blob`, and move `sharp` from devDependencies to dependencies (Vercel's runtime bundle only holds dependencies). Remove `express` from `server/package.json` (keep its scripts). Run `npm install`, then from `server/`: `node -e "import('express').then(() => console.log('ok'))"` prints `ok`. Add `server/pgdata/` to `.gitignore`.
- [ ] **Step 2: Write the failing tests.** `db-adapter.test.js`, all on `openDb(':memory:')`:
  - `toPositional("select '?', ?, ?")` equals `"select '?', $1, $2"`.
  - `count(*)` and `sum(amount)` results are `typeof 'number'`.
  - an `undefined` parameter is stored as null (`select ? is null`).
  - `run` returns `{ changes: 1 }` for an update that hits one row and `{ changes: 0 }` for none.
  - `transaction` commits on success; on a throw nothing written inside it is visible afterwards.
  - a nested `transaction` joins the outer one: the inner throw rolls back both writes.
  - a query made through the outer `db` inside the callback sees the callback's own uncommitted write; a query started outside never sees the write of a transaction that later rolls back.
  - `select count(*) as n from pg_tables where schemaname = 'public' and not rowsecurity` is 0.
  - `db.test.js`: port the existing database assertions (tables, seed once, reopening a folder keeps the data, check constraints, `PER_USER_TABLES` covers every table except `users`); drop the `ensureColumn`/`ADDED_COLUMNS` tests; the HTTP tests in that file move to Task 6.
- [ ] **Step 3: Run `cd server && node --test test/db-adapter.test.js test/db.test.js`.** Expected: FAIL (old sqlite module).
- [ ] **Step 4: Port `schema.sql` to Postgres.** Time default `(to_char(timezone('utc', now()), 'YYYY-MM-DD HH24:MI:SS'))`; `integer primary key` becomes `integer generated by default as identity primary key`; keep the `check` constraints and the `game_day`/`base_ref` columns inside `create table ai_jobs`; add the `seq` columns and the RLS statements; refresh the header comment (no more `data.db`, no `ADDED_COLUMNS`).
- [ ] **Step 5: Implement the adapter.** `placeholders.js` converts `?` to `$n`, skipping single-quoted text. `drivers/pg.js`: `Pool({ connectionString, max: 4, ssl: { rejectUnauthorized: false } unless the host is localhost })`, type parsers 20 and 1700 return `Number`; when `process.env.VERCEL` is set, call `attachDatabasePool(pool)` from `@vercel/functions`. `drivers/pglite.js`: dynamic `import('@electric-sql/pglite')`, a simple async mutex so a transaction owns the single connection and outside queries wait for it, same number parsing. `index.js`: `AsyncLocalStorage` holds the current transaction connection; `transaction` takes it from the store or begins one; `insertSeedUser` uses `insert ... on conflict do nothing` and `changes`. If 20 sequential `openDb(':memory:')` calls average over 300 ms, build one template per process (apply schema, `dumpDataDir('none')`, open copies with `loadDataDir`) and note the timing in the commit message.
- [ ] **Step 6: Run the two test files again.** Expected: PASS.
- [ ] **Step 7: Commit** (`Move the database layer to an async Postgres adapter`).

### Task 2: Core domain (members, ledgers, points, starter) goes async

**Files:**
- Modify: `server/domain/user.js`, `events.js`, `designs.js`, `blooms.js`, `clock.js`, `points.js`, `me.js`, `starter.js`
- Test: `server/test/points.test.js`, `clock.test.js`, `starter.test.js` (convert)

**Interfaces:**
- Consumes: Task 1 (`Db`, `transaction`).
- Produces, all now `async` (return Promises of the same values as before): `getUser(db, id)`, `logEvent`, `ownDesign`, `equipDesign`, `creditBlooms`, `debitBlooms`, `spendBlooms`, `nextSpot`, `autoUnlock`, `skipDay`, `availablePoints`, `recordOrder`, `recordFriendJoin`, `returnOrder`, `holdPoints`, `chargeHold`, `releaseHold`, `readMe`, `giveStarterOrder`, `isUntouched`.
- New: `lockUser(db, userId): Promise<void>` in `user.js` (`select id from users where id = ? for update`; GameError 404 when the member is missing). Still sync and pure: `gameDay`, `houseFor`, `boostFor`, `getSpot`, `getOption`.

- [ ] **Step 1: Convert the three test files.** Mechanical rules for every test file in Tasks 2 to 6: test callbacks become `async`; `openDb(':memory:')` becomes `await openDb(':memory:')`; every `db.prepare(...).get/all/run(...)` and every converted domain call gets `await`; write `(await db.prepare(...).get()).n`, never `await x.get().n`; `assert.throws(() => f())` becomes `await assert.rejects(() => f(), matcher)`; sqlite-only SQL in tests (`datetime('now')`, `rowid`, `insert or ignore`) becomes the Postgres form. Add to `points.test.js`: `lockUser` of an unknown member rejects with status 404.
- [ ] **Step 2: Run them.** `node --test test/points.test.js test/clock.test.js test/starter.test.js`. Expected: FAIL.
- [ ] **Step 3: Convert the modules.** Add `async`/`await`; `lockUser` is the first statement inside the transaction of `recordOrder`, `recordFriendJoin`, `returnOrder`, `holdPoints`, `settleHold` (used by `chargeHold` and `releaseHold`), `creditBlooms`, `debitBlooms`, `spendBlooms`. `holdPoints` uses `insert ... returning id` with `.get()` instead of `lastInsertRowid`. `returnOrder` uses `greatest(0, total_earned + ?)` instead of two-argument `max`. `ownDesign` uses `on conflict do nothing`. `isUntouched` counts stay `count(*) as n`.
- [ ] **Step 4: Run the three tests.** Expected: PASS.
- [ ] **Step 5: Commit** (`Make members, points, blooms and the starter async`).

### Task 3: Yard, designs and gallery go async

**Files:**
- Modify: `server/domain/aiDesigns.js`, `yard.js`, `gallery.js`
- Test: `server/test/yard.test.js`, `ai-designs.test.js` (convert)

**Interfaces:**
- Consumes: Task 2.
- Produces, `async`: `aiDesignRows`, `addAiDesign`, `isHiddenAiRef`, `hideAiDesign`, `getYard`, `pickFree`, `buyDesign`, `equip`, `markRevealed`, `listGallery`. Still sync: `ulid`, `publicIdFor`, `designView`, `sqlTime`, `isAiRef`, `ulidOf`.
- Changed: `designUrl(sha256, file)` uses `process.env.DESIGNS_BASE_URL ?? '/files/designs'`, read on every call.

- [ ] **Step 1: Convert the two test files** with the Task 2 rules. Add in `ai-designs.test.js`: with `DESIGNS_BASE_URL=https://blob.example/designs`, `designView(row).files.thumb` equals `https://blob.example/designs/<sha>/thumb.webp` (restore the variable after the test).
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Convert the modules.** `addAiDesign` takes the id from `select nextval(pg_get_serial_sequence('ai_designs', 'id')) as id` (not `max(id) + 1`) and inserts it explicitly. Replace `rowid` ordering with `seq` (`owned_designs`) in `yard.js`, `gallery.js` and `hideAiDesign`. In `getYard` and `listGallery` await each query before the loops.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** (`Make the yard, designs and gallery async`).

### Task 4: Design store (disk or Vercel Blob)

**Files:**
- Create: `server/ai/designStore.js`
- Modify: `server/ai/postprocess.js` (`finalize`), `server/ai/references.js` (`loadReferences`, `aiDesign`)
- Test: `server/test/design-store.test.js` (new), `server/test/postprocess.test.js` (finalize cases)

**Interfaces:**
- Produces: `diskStore(dir): DesignStore`, `blobStore({ put, fetchImpl, baseUrl }): DesignStore`, `designStoreFromEnv(): DesignStore` (Blob when `BLOB_READ_WRITE_TOKEN` is set, else `diskStore(DESIGNS_DIR)`), where `DesignStore = { exists(path): Promise<boolean>, write(path, bytes: Buffer, contentType: string): Promise<void>, read(path): Promise<Buffer> }` and `path` is `<sha256>/<file>`.
- Changed: `finalize({ raw, layer }, { dir, store = diskStore(dir ?? DESIGNS_DIR) })` and `loadReferences(db, job, { store, designsDir, ... })` (a `designsDir` still builds a disk store, so existing tests keep working). `writeOnce` semantics stay: never overwrite.

- [ ] **Step 1: Write the failing tests.** For both stores: `write` then `exists` is true and `read` returns the same bytes; a second `write` to the same path does not replace the content; `exists` of an unknown path is false. For `blobStore` use injected fakes: `put` is called with pathname `designs/<path>`, `{ access: 'public', addRandomSuffix: false, allowOverwrite: false }`, and the content type; an "already exists" error from `put` counts as success. `finalize` with `{ store }` writes the five files named in `POSTPROCESS.files` through the store.
- [ ] **Step 2: Run `node --test test/design-store.test.js test/postprocess.test.js`.** Expected: FAIL.
- [ ] **Step 3: Implement** the two stores and wire `finalize` and `references.js` to use `store.write/exists/read` instead of `fs`.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** (`Keep generated pictures in a design store, disk or Blob`).

### Task 5: AI jobs, queue and the waitUntil runner

**Files:**
- Modify: `server/ai/jobs.js`, `server/ai/queue.js`, `server/routes/ai.js`
- Test: `server/test/jobs.test.js`, `ai-routes.test.js`, `ai-live.test.js` (convert), `server/test/wait-until-queue.test.js` (new)

**Interfaces:**
- Consumes: Tasks 2 to 4.
- Produces, `async`: `createJob`, `readJob`, `readActiveJob`, `recoverStaleJobs`, `runJob(db, jobId, { store, designsDir, ... })`; the local queue's `resume()` is `async`; `createWaitUntilQueue(db, runOptions, { waitUntil = realWaitUntil } = {}): { enqueue(jobId): void, resume(): Promise<string[]>, idle(): Promise<void> }` in `queue.js`. `enqueue` calls `waitUntil(runJob(db, jobId, runOptions))` and returns at once; `resume` returns `[]`.
- Config: `globalCap()` in `jobs.js` returns `Number(process.env.AI_GLOBAL_DAILY_CAP)` when that is a positive integer, else `AI_RULES.globalDailyCap`.

- [ ] **Step 1: Convert the three test files** (Task 2 rules). `jobs.test.js` is the largest (1141 lines): do it in two passes (creation and reading, then running and recovery). Add:
  - `AI_GLOBAL_DAILY_CAP=1` makes the second paid job (set up like the existing global-cap test) fail with `STUDIO_RESTING`.
  - two `createJob` calls started together for the same member with different keys: one resolves, the other rejects with code `JOB_ACTIVE`, and `points_ledger` holds exactly one active hold.
  - `createWaitUntilQueue`: a spy `waitUntil` is called once with a Promise; awaiting that Promise leaves the job `ready`.
  - `resetSeedUser` while a job is `painting` (generator never resolves, then the test aborts it): afterwards no `active` hold exists and `runJob` has not thrown.
- [ ] **Step 2: Run `node --test test/jobs.test.js test/ai-routes.test.js test/ai-live.test.js test/wait-until-queue.test.js`.** Expected: FAIL.
- [ ] **Step 3: Convert the modules.** `await` every db call and every domain call; `rowid` becomes `seq` in the three ordered queries; `const { changes } = await db.prepare(...).run(...)` in `advance`; `createJob`, `failJob` and `commitSuccess` start their transaction with `await lockUser(db, <member>)`; `commitSuccess` is now `async` and the comment "no awaits" in `runJob` is replaced by an honest one (the commit is atomic through the transaction). `routes/ai.js` handlers become `async`.
- [ ] **Step 4: Run the four test files.** Expected: PASS.
- [ ] **Step 5: Commit** (`Make AI jobs async and add a queue that runs jobs in waitUntil`).

### Task 6: Routes, app, bootstrap and the local server

**Files:**
- Modify: `server/routes/me.js`, `demo.js`, `yard.js`, `gallery.js`, `dev.js` (only the factory signature if needed), `server/app.js`, `server/index.js`
- Create: `server/bootstrap.js`
- Test: `server/test/yard-routes.test.js`, `demo.test.js`, `dev.test.js` (convert); `server/test/me-routes.test.js` (new: the five `/api/me` and `/api/health` tests that Task 1 took out of `db.test.js`, converted; the old text is kept in the scratchpad as `me-routes-part.txt`); `server/test/bootstrap.test.js` (new)

**Interfaces:**
- Produces: `bootstrap({ openDb = openDb, makeQueue }: { openDb?: () => Promise<Db>, makeQueue?: (db: Db) => Queue } = {}): Promise<{ db, app }>` in `bootstrap.js`: `await openDb()`, then inside one transaction `lockUser`, `if (await isUntouched(db)) await giveStarterOrder(db)`, then `createApp(db, { placementsFile: process.env.PLACEMENTS_FILE, ai: { queue: makeQueue?.(db) } })`.
- `createApp(db, { placementsFile, ai })` keeps its shape; `ai.store` is accepted next to `ai.designsDir`; `/files/designs` static serving is mounted only when the store is a disk store.
- `GET /api/health`: 200 `{ server: 'ok', database: 'ok' }` (the `sqlite` field goes away; the client does not read it, check with grep); when `select 1` throws: 503 `{ server: 'ok', database: 'down' }`.

- [ ] **Step 1: Convert the three test files** (Task 2 rules). Add `bootstrap.test.js` (env `DB_DIR=memory://`): two `bootstrap({ openDb: async () => sharedDb })` calls started together leave exactly two unlocked spots and one `opening` plus one `starter_order` row in `blooms_ledger`; `health` returns 503 with `database: 'down'` when the db's `prepare` throws.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Handlers become `async` with `await`. `server/index.js`: load `.env`, `const { app, db } = await bootstrap()`, `await recoverStaleJobs(db)`, `await app.locals.aiQueue.resume()`, listen. Default `ai.queue` stays the in-process queue.
- [ ] **Step 4: Run the whole suite:** `cd server && npm test`. Expected: PASS for every file (this is the first point where the whole suite must be green again). Then `npx oxlint` at the root and `npm run build`: clean.
- [ ] **Step 5: Smoke the local server on scratch ports** with `DB_DIR` pointing at a new folder in the scratchpad, `AI_MODE=mock`, `PORT=3101`: `curl :3101/api/health` shows `database":"ok"`; `curl :3101/api/me` shows `blooms` 0, `pointBalance` 350; stop only that pid.
- [ ] **Step 6: Commit** (`Make routes async and start the app through bootstrap`).

### Task 7: Vercel entry, config and docs

**Files:**
- Create: `server/vercel.js`, `api/index.js`, `vercel.json`, `server/test/vercel.test.js`
- Modify: `.env.example`, `README.md`

**Interfaces:**
- Consumes: Tasks 4 to 6.
- Produces: `server/vercel.js` exports `createHandler({ openDb }): (req, res) => Promise<void>` and, as default, `createHandler({})`. The handler boots once per instance with `bootstrap({ openDb, makeQueue: (db) => createWaitUntilQueue(db, { store: designStoreFromEnv() }) })` and calls the Express app; a failed boot is not cached, so the next request tries again. `api/index.js`: `export { default } from '../server/vercel.js'`.
- `vercel.json`: `functions["api/index.js"] = { maxDuration: 300, includeFiles: "{public/exterior/**,shared/*.json,server/db/schema.sql}" }`; rewrite `/api/(.*)` to `/api`; no SPA fallback unless `grep` shows the app uses path routes (the client has none today: `grep -rn "pushState\|location.pathname" src` is empty).
- Env contract (document in `.env.example`): `DATABASE_URL`, `DB_DIR`, `ARK_API_KEY`, `AI_MODE`, `AI_GLOBAL_DAILY_CAP`, `DEMO_TOOLS`, `DESIGNS_BASE_URL`, `BLOB_READ_WRITE_TOKEN`, `GAME_TZ`; build-time `VITE_FEATURE_YARD`, `VITE_DEMO_TOOLS`.

- [ ] **Step 1: Write the failing tests.** `vercel.test.js`: with `DB_DIR=memory://`, serve `handler` from `http.createServer`; `GET /api/health` is 200 with `database: 'ok'`; `GET /api/me` returns `pointBalance` 350; a second request reuses the same app (boot ran once; count `openDb` calls through an injected hook). Parse `vercel.json`: `maxDuration * 1000` is greater than `AI_RULES.liveTimeoutMs`; the `/api/(.*)` rewrite exists; `includeFiles` mentions `public/exterior`.
- [ ] **Step 2: Run `node --test test/vercel.test.js`.** Expected: FAIL.
- [ ] **Step 3: Implement** the three files and update `.env.example` and the README (local run with PGlite, deploy notes in five lines).
- [ ] **Step 4: Run it.** Expected: PASS. Then `npm test` (server), `npx oxlint`, `npm run build`, `npm run test:scripts`: all clean.
- [ ] **Step 5: Commit** (`Add the Vercel entry point and configuration`).

### Task 8: Check the code against the real Supabase database

**What changed from the first draft:** the MCP role cannot change the `postgres` password ("Only superusers can alter privileged roles"), and the sandbox resets raw Postgres connections to Supabase hosts, so the local app cannot be run against Supabase from this machine. The real-database check is split in two: the schema and key statements are validated here through the MCP; the pooler connection and the concurrency check run from Vercel's side in Task 9.

**Files:** none in git.

- [x] **Step 1: A dedicated database role.** Created `referral_app` (login, no superuser, no bypass of row level security) through `execute_sql`, with the password supplied as a precomputed SCRAM-SHA-256 verifier so the plain password never appeared in chat. The plain password is in the session scratchpad only (mode 600). Granted `usage, create` on schema `public`.
- [x] **Step 2: Schema and key statements on real Postgres 17.** Applied the whole of `schema.sql` plus sample SQL in a throwaway schema: `for update`, `on conflict do nothing`, `nextval(pg_get_serial_sequence(...))`, `greatest(0, ...)`, identity columns and row level security all worked, and 13 of 13 tables had row level security on. Dropped the throwaway schema afterwards (0 left over).
- [ ] **Step 3: Pooler connection and concurrency (moves to Task 9 Step 4).** `/api/health` on the preview proves the pooler string and password. If the host is wrong the error appears there; try `aws-0-us-east-1` then `aws-1-us-east-1` (port 6543, user `referral_app.izpbqiydzgbzjdflsczl`), or ask Frank for the "Transaction pooler" string from the Connect button. The preview runs `AI_MODE=mock`, so two simultaneous `POST /api/ai/jobs` with different `Idempotency-Key` values cost nothing: one 200, one 409 `JOB_ACTIVE`, then `select count(*) from points_ledger where hold_state = 'active'` is 0 and only one `ai_job_start` event exists.
- [ ] **Step 4: Security advisors** (`get_advisors`, security) once the first deploy has created the real tables in `public`: no table without row level security. Fix `schema.sql` and redeploy if anything is reported.
- [ ] **Step 5: Reset the remote data** with the demo reset route so Frank's first look starts clean.

### Task 9: Vercel project, storage, environment and preview deploy

**Files:** `.vercel/` (ignored), no source changes expected.

- [ ] **Step 1: Ask Frank once, in one message, to approve:** pushing branch `supabase-port` to the private GitHub repo; creating Vercel project `down-home-referral` linked to that repo; creating a Vercel Blob store for it; copying the Seedream key from `.env` into the project's environment without showing it; and running one live design as the smoke test (costs Seedream credits). Wait for the answer.
- [ ] **Step 2: Create and link the project** (Vercel MCP `create_git_project` or `vercel link --yes`), framework Vite, production branch `main`. Create the Blob store (`create_storage_stores_blob`), connect it to the project; confirm `BLOB_READ_WRITE_TOKEN` exists (`filter_project_envs`), then set `DESIGNS_BASE_URL=https://<store-id>.public.blob.vercel-storage.com/designs` (store id from `get_storage_stores_by_id`).
- [ ] **Step 3: Set environment** for Production and Preview: `DATABASE_URL` (the string from Task 8), `ARK_API_KEY`, `AI_MODE=live`, `DEMO_TOOLS=1`, `AI_GLOBAL_DAILY_CAP=20`, `VITE_FEATURE_YARD=1`, `VITE_DEMO_TOOLS=1`. Use `vercel env add ... < file` or the MCP `create_project_env`; verify names with `filter_project_envs` (never decrypt values).
- [ ] **Step 4: Deploy a preview** (`vercel deploy`, then read the build log if it fails). Check with `curl`: `/` is the app (200, HTML), `/exterior/...` art is served, `/api/health` is `database":"ok"`, `/api/me` shows the starter state, `/api/yard/cottage` lists scenes (proves `shared/*.json` and the rewrite work). If the preview is behind Vercel login, use `get_access_to_vercel_url`/the shareable-link tool only for my own checks.
- [ ] **Step 5: One live design** (the approved smoke test): place a design through the API or the page, wait for `ready`; confirm the picture URLs start with `DESIGNS_BASE_URL` and load (200), the job took under 240 s, points were charged once (balance 350 down to 250). If Seedream times out from the US region, report the timing to Frank before changing anything.

### Task 10: Production link, memory and hand-over

- [ ] **Step 1: Merge and push.** Fast-forward `main` to `supabase-port`, check `git log` for any Claude/co-author line (none allowed), push `main` and `exterior-game`.
- [ ] **Step 2: Production deploy** from `main` (`vercel deploy --prod` or the Git push). Confirm the production alias `https://down-home-referral.vercel.app` (or the alias Vercel reports) answers 200 without a Vercel login. If it asks for a login, show Frank the setting and ask before turning protection off for it.
- [ ] **Step 3: Final checks on the live link:** the Task 9 `curl` list again, plus one browser look (page loads, yard shows the starter spots, Reset works). No more live designs than Frank approved.
- [ ] **Step 4: Update the records:** memory `share-link-deploy.md` and `exterior-pivot.md` (link, project ids, env names without values, how to redeploy, what the free Supabase pause means), the SDD ledger, `problems-encountered.md`, README.
- [ ] **Step 5: Give Frank the link** with: what to do first (Reset), the 20-designs-a-day cap, that everyone shares one member, that the Supabase project pauses after a week of no use (how to wake it), and the two open offers (a visitor-per-person mode, an access code).
