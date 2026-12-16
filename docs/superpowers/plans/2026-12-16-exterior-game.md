# Down Home Exterior Game: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the interior decorate section of the referral app with the exterior yard game POC: blooms meter, pick 1 of 3, clickable swaps, live AI Remix with held and refunded points, gallery IDs, chores, XP and visitors, a share card, and demo controls. It runs on a laptop and on a phone via an HTTPS tunnel.

**Architecture:** The Express server is authoritative for every balance and rule (pure domain modules + thin routes + SQLite via `node:sqlite`). React renders the yard as stacked DOM image layers with CSS motion, loaded as a lazy chunk behind a feature flag. Seedream is called only from the server, through one client module with a mock mode.

**Tech Stack:** React 19.3, Vite 8.4, Express 5.3, `node:sqlite`, `node:test`, `sharp` (server and scripts), Playwright (end-to-end, Phase 7). Node from nvm (`. ~/.nvm/nvm.sh`).

**Spec:** `/Users/a1/Documents/first docs/project-1-referral-gamification/02-design/2026-12-16-exterior-game-design-spec.md` (sections 5, 6 and 11 are binding; read it before any task).

**Repo root for all paths below:** `project-1-referral-gamification/04-build-mock/referral-app/`

## Global Constraints
- **Server-authoritative:** the client sends intents only. All costs, balances, XP and caps are computed in `server/domain/*`.
- **All tunable numbers live in `shared/game.config.js` or `shared/ai.config.js`.** No magic numbers in domain or UI code.
- **House thresholds (Total Points Earned):** Cottage 0, Farmhouse 400, Manor 1900, Estate 9000. Boosts: 1.0 / 1.25 / 1.5 / 2.0.
- **Points (rules page):** own order `floor(2 × min($,200) × boost)`; friend joins `10` (≤5 a calendar month); friend's first order `floor(3 × min($,200) × boost)`; friend's later order `floor(1 × min($,200) × boost)`.
- **Blooms:** own order `min(floor($/10), 20)`; friend joins `5` (same monthly limit); friend's first order `30`; friend's later order `5`. The balance never goes below 0.
- **Spot unlock costs in order:** Cottage 15, 20 · Farmhouse 25, 30 · Manor 35, 40 · Estate 45, 50, 55, 60, 65, 70. Other designs: Cottage 25, Farmhouse 40, Manor 55, Estate 70 blooms.
- **Seed mock user:** first name "Frank", referral code `FRANK-DH`, `total_earned = 350`, `point_balance = 350`, `blooms = 3` (25% of 15, floored). That's Cottage.
- **AI:** price 100 points; 3 paid jobs per user per day; global daily cap 200; timeout 90 s; one active job per user; one free retry per paid job (not counted toward the cap); Estate Court excluded; "Create" only when the spot has an equipped design.
- **XP thresholds L1–L8:** 0, 60, 150, 270, 420, 600, 810, 1050. Chore XP 20 each, chore XP cap 60 a day. Other XP: first reveal 30, album page 40, star-up 25, AI design 15, new visitor 20.
- **Keepsakes:** L2 gnome, L3 frame "Garden", L4 bird bath, L5 lantern, L6 title "Green Thumb", L7 wind chime, L8 frame "Golden Hour".
- **Chores, visitors and ornaments only in Cottage and Farmhouse.** Manor and Estate are decorate-only.
- **Day boundary:** server time zone `GAME_TZ` (default `America/New_York`) plus the user's `day_offset` (demo "skip a day").
- **Copy:** AI designs say "Yours · one of a kind", never "own" or "copyright". AI tag "✨ AI". Public ID `DH-<HOUSE>-<SPOT>-<serial6>`, for AI designs only.
- **Motion:** only `transform` and `opacity` animate; at most 5 ambient loops; no shake, confetti or squash-and-stretch. Reveal 1.5–2 s, skippable. Everything pauses when the document is hidden, the window is blurred, or the game is off screen. `prefers-reduced-motion` → no loops, instant reveal.
- **Accessibility:** interactive things are `<button>`s with labels; targets ≥44 px on phones and ≥24 px on desktop; status changes announced through an `aria-live="polite"` region.
- **No real Seedream call without Frank's explicit approval in that moment.** `AI_MODE=mock` is the default. Scripts that can spend credits need `--approve`.
- **Secrets** come only from the env or `~/.ark-api-key` (existing resolution order). Never log them. `.env` is gitignored.
- **Model per task:** marked on each task (Haiku for mechanical work, Sonnet for logic and UI). The lead (Opus) reviews at each phase checkpoint.

## Review Focus
1. **Double tap or flaky network on "Create":** a repeated `POST /api/ai/jobs` with the same `Idempotency-Key` returns the same job and holds points once. Test in Task 4.3.
2. **Server restarts mid-generation:** on startup, jobs `running` or `queued` for more than 90 s are failed and their holds released. Test in Task 4.3.
3. **A return after the blooms were spent:** blooms floor at 0, unlocked spots and owned designs stay, and the point balance may go negative. Test in Task 2.1.
4. **Completing the same chore twice, or around midnight:** the second completion in the same game day is rejected, and `day_offset` moves the day. Test in Task 5.2.
5. **Seedream returns an opaque image although transparency was requested:** the alpha check routes it to the magenta-key fallback; it never lands as an opaque box in the yard. Test in Task 4.2.

---

## File structure
```
shared/game.config.js        houses, boosts, rules, spots, costs, XP, keepsakes, chores, visitors, curb rules
shared/ai.config.js          chips, templates, price, caps, timeout, style anchor
shared/exterior.manifest.json  generated: scenes, options, files, crops, sizes (Task 1.1)
shared/placements.json       per-option {x,y,w} and per-scene anchors (Task 1.2)
server/index.js              app wiring only
server/db/schema.sql, server/db/index.js
server/domain/{house,points,blooms,yard,xp,curb,chores,visitors,events}.js
server/ai/{seedream,mock,prompt,postprocess,jobs}.js
server/routes/{me,demo,yard,ai,gallery,life,share,admin,dev}.js
server/storage/designs/      generated files (gitignored)
server/test/*.test.js        node:test
scripts/prepare-assets.mjs, scripts/generate-art.mjs
public/exterior/<house>/<scene>/…  generated images (gitignored, rebuilt by script)
src/api.js
src/game/ExteriorGame.jsx (lazy root), Scene.jsx, TopBar.jsx, DesignPanel.jsx, AiCreate.jsx,
         Gallery.jsx, ChoreLayer.jsx, VisitorLayer.jsx, Journal.jsx, FogView.jsx, ShareButton.jsx,
         DemoPanel.jsx, Reveal.jsx, game.css
src/game/hooks/{useVisibilityPause,useReducedMotion,useApi}.js
src/dev/PlacementTool.jsx
e2e/*.spec.js                Playwright
```

---

## Phase 0: Foundations
**Checkpoint 0 (Frank):** `npm run dev:all` shows the existing pages. The game slot shows "Yard coming soon" behind the flag. `GET /api/me` returns the seed user.

### Task 0.1: Repo, scripts, server test harness, DB and `/api/me` · *Sonnet*
**Files:** Create `.env.example`, `server/db/schema.sql`, `server/db/index.js`, `server/routes/me.js`, `server/test/db.test.js`, `shared/game.config.js` (houses, boosts and seed user only for now). Modify `server/index.js`, `server/package.json`, `package.json`, `.gitignore`, `README.md`, `vite.config.js`.

**Interfaces – Produces:**
- `openDb(file = process.env.DB_FILE ?? 'data.db') → DatabaseSync` (applies `schema.sql`, seeds the user if missing; `':memory:'` for tests)
- `createApp(db) → express.Application` (exported from `server/app.js`; `index.js` only calls `listen(process.env.PORT ?? 3001)`)
- `GET /api/me` → `{ id, firstName, referralCode, pointBalance, totalEarned, blooms, house: 'cottage'|'farmhouse'|'manor'|'estate', level, xp }`
- Tables (all in `schema.sql`): `users, points_ledger, blooms_ledger, unlocked_spots, equipped, owned_designs, ai_designs, ai_jobs, chores, xp_ledger, keepsakes, visitors_met, events`

- [ ] Step 1: `git init`, `.gitignore` adds `.env`, `server/data.db`, `server/storage/`, `public/exterior/`. Initial commit of the existing app as-is.
- [ ] Step 2: Write the failing test `db.test.js`: `openDb(':memory:')` creates every table above, and the seed user has `total_earned 350, point_balance 350, blooms 3`. `createApp(db)` with supertest-free `fetch` against `app.listen(0)`: `GET /api/me` → `house === 'cottage'`.
- [ ] Step 3: Run `cd server && node --test` → FAIL.
- [ ] Step 4: Implement the schema, `openDb` and `createApp` with `express.json()`, and the `me` route.
- [ ] Step 5: Run `node --test` → PASS.
- [ ] Step 6: Vite `server.proxy`: `/api` and `/files` → `http://localhost:3001`. Root `package.json` scripts: `dev:all` (vite + server, both). README: how to run, the nvm note, the tunnel note (filled in Task 7.2).
- [ ] Step 7: Commit.

### Task 0.2: Front-end wiring and feature flag · *Haiku*
**Files:** Create `src/api.js`, `src/game/ExteriorGame.jsx` (placeholder). Modify `src/App.jsx`, `src/data.js`; delete `src/components/DecorateSection.{jsx,css}` and the unused `hero.png`, `react.svg`, `vite.svg`.
**Interfaces – Produces:** `api.get(path)`, `api.post(path, body, { idempotencyKey })` → parsed JSON, or throws `{ status, error }`. `App` renders `<Suspense><ExteriorGame/></Suspense>` (via `React.lazy`) on `/my-down-home` when `import.meta.env.VITE_FEATURE_YARD === '1'`.
- [ ] Step 1: Remove `roomPoints`, `owned`, `placements`, the redeem → room-points logic, `ITEMS`, `CATEGORIES`, `SLOTS_PER_ZONE`, `STARTING_ROOM_POINTS`. Keep the HousePanel's room demo untouched.
- [ ] Step 2: `npm run build` → succeeds. The build output lists a separate chunk for `ExteriorGame`.
- [ ] Step 3: `npm run lint` → no errors. Commit.

---

## Phase 1: Assets
**Checkpoint 1 (Frank + lead):** the placement tool shows all 36 options sitting correctly on their scenes, matching the `Example.png` references.

### Task 1.1: Asset prep script and manifest · *Haiku*
**Files:** Create `scripts/prepare-assets.mjs`, `shared/game.config.js` (add the `spots` list: id, house, scene, label, order, cost, the source folder and the 3 option files from spec §6.3 / exterior plan §2), `scripts/test/prepare-assets.test.js`.
**Interfaces – Produces:** `shared/exterior.manifest.json`:
`{ scenes: [{ id, house, base: {avif, webp, w:1536, h:1024}, overview? }], options: [{ id, spotId, name, mode:'layer'|'swap', crop:{x,y,w,h}, files:{avif1024, avif1536, webp1024, webp1536, thumb} }] }`
- [ ] Step 1: Failing test: running the script on a fixture folder (2 tiny PNGs, one 1672×941) gives the manifest with every canvas normalised to 1536×1024 (letterboxed, transparent), the crop equal to the alpha bounding box, and all 5 files existing.
- [ ] Step 2: Run `node --test scripts/test` → FAIL.
- [ ] Step 3: Implement with `sharp` (dev dependency at the root). Source: `../../03-asset-plan/DH Game Visual Assets/`. Output: `public/exterior/`. AVIF quality 60, WebP quality 80, thumbnail 256 px WebP.
- [ ] Step 4: Tests PASS. Run on the real assets; report the total output size (expected about 6–12 MB).
- [ ] Step 5: Commit the script, config and manifest (not the images).

### Task 1.2: Placement tool and placements · *Sonnet* (+ lead eyeballs)
**Files:** Create `src/dev/PlacementTool.jsx`, `server/routes/dev.js`, `shared/placements.json`.
**Interfaces – Produces:** `placements.json`: `{ options: { [optionId]: {x,y,w} }, anchors: { [sceneId]: { chores: {[choreId]:{x,y}}, visitors: {[visitorId]:{x,y}}, ornaments: [{x,y}], feeder:{x,y} } } }`. `POST /api/dev/placements` writes the file (only when `NODE_ENV !== 'production'`). Route `#/dev/placement`.
- [ ] Step 1: The tool shows a scene, its options, a semi-transparent `Example.png` overlay toggle, drag-to-move and a scale slider. Default placement for aligned layers = crop box.
- [ ] Step 2: Place the loose Manor and Estate options and shrink Farmhouse V6. Set Cottage and Farmhouse anchors (6 chore spots, 6 visitors, 2 ornaments, feeder).
- [ ] Step 3: Lead review with screenshots of all 14 scenes. Commit.

---

## Phase 2: Economy back end (TDD)
**Checkpoint 2 (lead):** all domain tests pass. A curl demo: `+order $100` → points and blooms rise; the first spot unlocks.

### Task 2.1: House, points and demo events · *Sonnet*
**Files:** Create `server/domain/house.js`, `server/domain/points.js`, `server/domain/events.js`, `server/routes/demo.js`, `server/test/points.test.js`.
**Interfaces – Produces:**
- `houseFor(totalEarned) → houseId`
- `recordOrder(db, userId, dollars, { friend: false|'first'|'later' }) → { orderId, points, blooms }`
- `recordFriendJoin(db, userId) → { points, blooms }` (monthly limit 5)
- `returnOrder(db, userId, orderId) → { points, blooms }`
- `holdPoints(db, userId, amount, ref) → holdId` · `chargeHold(db, holdId)` · `releaseHold(db, holdId)`; available balance = balance − active holds
- `logEvent(db, userId, name, data)`
- `POST /api/demo/order {dollars}`, `/api/demo/friend-join`, `/api/demo/friend-order {dollars, first}`, `/api/demo/return {orderId}`, `/api/demo/skip-day`, `/api/demo/reset` (all disabled when `NODE_ENV === 'production'`)
- [ ] Step 1: Failing tests:
  - `houseFor(399) === 'cottage'`, `houseFor(400) === 'farmhouse'`, `houseFor(1900) === 'manor'`, `houseFor(9000) === 'estate'`
  - $100 at Cottage → 200 points, 10 blooms; $250 at Farmhouse → 500 points (capped at $200 × 2 × 1.25), 20 blooms
  - Friend's first $100 at Cottage → 300 points, 30 blooms; the 6th join in a month → 0 points, 0 blooms
  - **Return after spending:** blooms 10 → spend 8 → return the $100 order → blooms 0 (not −8), and the unlocked spot stays
  - A hold of 100 on a balance of 350 → available 250; release → 350; charge → balance 250
  - Crossing 400 total earned moves the user to Farmhouse
- [ ] Step 2: Run → FAIL. Step 3: Implement. Step 4: Run → PASS. Step 5: Commit.

### Task 2.2: Blooms, auto-unlock, buy and equip · *Sonnet*
**Files:** Create `server/domain/blooms.js`, `server/domain/yard.js`, `server/routes/yard.js`, `server/test/yard.test.js`.
**Interfaces – Consumes:** `houseFor`, the points ledger, `logEvent`.
**Produces:**
- `creditBlooms(db, userId, n, reason)` → then `autoUnlock(db, userId)`: while blooms ≥ the next spot's cost **and** that spot's house ≤ the user's house → deduct, insert into `unlocked_spots` (`revealed = 0`)
- `nextSpot(db, userId) → { spotId, cost } | null`
- `getYard(db, userId, house) → { house, locked: bool, scenes:[{ sceneId, spots:[{ spotId, unlocked, revealed, equipped, owned:[optionId|aiId], canCreate }] }], meter:{ blooms, nextCost }, newSpots:[spotId] }`
- `pickFree(db, userId, spotId, optionId)` (only when the spot has no owned design; Estate Court is auto-owned on unlock)
- `buyDesign(db, userId, optionId)` (cost by house; error `INSUFFICIENT_BLOOMS`)
- `equip(db, userId, spotId, designRef)` (must be owned) · `markRevealed(db, userId, spotId)`
- `GET /api/yard/:house`, `POST /api/yard/pick`, `/buy`, `/equip`, `/revealed`
- [ ] Step 1: Failing tests:
  - Seed 3 blooms + a $120 order (12) = 15 → the Cottage path unlocks, blooms 0
  - Blooms banked at a fully unlocked Cottage: 100 blooms, Cottage only → 2 unlocks (35 spent), 65 banked; moving to Farmhouse → 25 + 30 spent, 10 left
  - `buyDesign` at 24 blooms for a Cottage option → `INSUFFICIENT_BLOOMS`; at 25 → owned, blooms 0
  - `equip` of an unowned design → error; `canCreate` false on the Estate Court spot and on an empty spot
- [ ] Step 2: Run → FAIL. Step 3: Implement. Step 4: Run → PASS. Step 5: Commit.

---

## Phase 3: Yard UI
**Checkpoint 3 (Frank):** on laptop and phone-emulation, Frank can place an order in the demo panel, watch the meter fill, see the spot reveal, pick, buy and swap. Higher houses show fog.

### Task 3.1: Scene, hotspots, phone pan and pause · *Sonnet*
**Files:** Create `src/game/Scene.jsx`, `src/game/hooks/useVisibilityPause.js`, `src/game/hooks/useReducedMotion.js`, `src/game/game.css`; modify `ExteriorGame.jsx`.
**Interfaces – Produces:**
- `<Scene scene manifest placements yardScene onSpot(spotId) paused />` renders the base plus equipped layers (`<picture>` AVIF → WebP, 1024/1536 `srcset`) positioned in scene pixels scaled by the container width, plus one `<button aria-label="{spot label}: {design name}">` per spot
- `useVisibilityPause(ref) → paused:boolean` (true on `document.hidden`, window `blur`, or `IntersectionObserver` < 10% visible)
- The phone (<700 px wide) shows the scene at full container height with horizontal scroll (`touch-action: pan-x`); tapping a spot scrolls it to centre
- A shared paper-grain overlay (one small tiling texture, `mix-blend-mode: multiply`, opacity ≈0.15) over the scene
- Ambient loops (smoke, sway, shimmer, clouds; max 5) as CSS classes, given `animation-play-state: paused` when `paused` or reduced motion is on
- [ ] Step 1: Implement. Step 2: Manual check: blur the window → animations stop (DevTools Animations panel). Step 3: `npm run build` → the game is still a separate chunk. Commit.

### Task 3.2: Design panel, reveal, buy and swap · *Sonnet*
**Files:** Create `src/game/DesignPanel.jsx`, `src/game/Reveal.jsx`, `src/game/useApi.js`.
**Interfaces – Consumes:** `/api/yard/*`. **Produces:** `<DesignPanel spot yardSpot onClose />` lists the 3 standard designs (owned, buyable "🔒 25🌸", or free-pick) plus owned AI designs, and a "✨ Create a new one · 100 pts" entry (disabled with a reason when `!canCreate`). `<Reveal spotId onDone />` plays the 1.5–2 s settle-in (ghost → commit → dust sprites → camera push), skippable by tap or key, instant under reduced motion; calls `/api/yard/revealed`.
- [ ] Step 1: Implement. Bottom sheet on phone, side panel on desktop; focus trapped, Esc closes. Step 2: Manual check of the free pick → reveal → buy → swap. Commit.

### Task 3.3: Top bar, fog houses and demo panel · *Sonnet*
**Files:** Create `src/game/TopBar.jsx`, `src/game/FogView.jsx`, `src/game/DemoPanel.jsx`.
**Interfaces – Produces:** `<TopBar me yard />` shows 🌸 blooms against the next cost (a progress bar), Gardener level and XP, and curb stars. House tabs: higher houses render `<FogView house />`: the Overview + a fog layer + a "?" per spot + "Move into the {House} at {threshold} points" with progress. The first view after moving in plays the fog-clear animation (once). `<DemoPanel />` is shown when `import.meta.env.DEV` or `?demo=1`: buttons for every `/api/demo/*` route, plus the AI mock mode switch (Task 4.3).
- [ ] Step 1: Implement. Step 2: Manual check of the Checkpoint 3 script. Commit.

---

## Phase 4: AI Remix (live must work)
**Checkpoint 4a (lead):** all AI tests pass in mock mode, including refunds. **Checkpoint 4b (Frank, gated):** one live generation works end to end.

### Task 4.1: Seedream client, mock and prompt builder · *Sonnet*
**Files:** Create `server/ai/seedream.js`, `server/ai/mock.js`, `server/ai/prompt.js`, `shared/ai.config.js`, `server/test/ai-client.test.js`. Refactor `03-asset-plan/seedream/generate.mjs` to import the shared client.
**Interfaces – Produces:**
- `generateImage({ prompt, images: Buffer[], background: 'transparent'|'opaque', size: '1536x1024' }, { fetchImpl, apiKey }) → { png: Buffer, reportedBackground }`. Sends `model doubao-seedream-5-5-261028`, `image` as PNG data URIs, `output_format 'png'`, `response_format 'b64_json'`, `watermark` from config, `safety_identifier`. Throws `{ code: 'FILTERED' | 'RATE_LIMIT' | 'HTTP_<n>' | 'TIMEOUT' }`.
- `mockGenerate({ images }, { mode: 'success'|'fail'|'timeout', delayMs }) → same shape` (hue-shifts and tints the first reference with `sharp`)
- `buildRemixPrompt(spotId, chips) → string` (from `ai.config.js` templates; rejects chip values not on the list)
- [ ] Step 1: Failing tests with a stub `fetchImpl`: the request body has the exact fields above; the image is a `data:image/png;base64,` string; the key never appears in a thrown error message; a 400 with a content-filter code maps to `FILTERED`; `buildRemixPrompt('cottage-beds', {colour:'cool', season:'winter', style:'romantic', extra:'roses'})` contains "soft blues, lavender and silver-green" and "Transparent background"; an unknown chip throws.
- [ ] Step 2: FAIL → implement → PASS. Commit.

### Task 4.2: Post-processing and the transparency fallback · *Sonnet*
**Files:** Create `server/ai/postprocess.js`, `server/test/postprocess.test.js`, `server/test/fixtures/` (small PNGs: transparent object, opaque-on-magenta, opaque-on-white).
**Interfaces – Produces:**
- `hasUsefulAlpha(png) → bool` (≥5% fully transparent pixels)
- `keyMagenta(png) → png` (#FF00FF ± tolerance → alpha, 1 px feathered edge)
- `fitToBox(png, crop:{x,y,w,h}, canvas:{w:1536,h:1024}) → png` (trim to the alpha bounding box, scale to fit the crop box, keep aspect, centre on the bottom edge)
- `finalize(png) → { sha256, files: {png, webp1024, webp1536, thumb} }` written under `server/storage/designs/<sha256>/`
- `rejectIfBad(png) → throws 'BLANK'|'OPAQUE'` (less than 1% opaque pixels, or no alpha after the fallback)
- [ ] Step 1: Failing tests: transparent fixture → `hasUsefulAlpha` true; the magenta fixture → after `keyMagenta`, corner pixel alpha is 0 and the centre is opaque; **an opaque white fixture → `rejectIfBad` throws `OPAQUE`** (Review Focus 5); `fitToBox` output is 1536×1024 and its alpha bounding box lies inside the crop.
- [ ] Step 2: FAIL → implement → PASS. Commit.

### Task 4.3: AI jobs: hold, charge, refund, retry, caps · *Sonnet*
**Files:** Create `server/ai/jobs.js`, `server/routes/ai.js`, `server/routes/gallery.js`, `server/test/jobs.test.js`.
**Interfaces – Consumes:** 4.1, 4.2, `holdPoints/chargeHold/releaseHold`, `equip`.
**Produces:**
- `POST /api/ai/jobs { spotId, chips, retryOf? }` + header `Idempotency-Key` → `{ jobId, status }`. Errors: `NOT_ALLOWED` (no equipped design, or Court), `INSUFFICIENT_POINTS`, `DAILY_LIMIT`, `STUDIO_RESTING` (global cap), `JOB_ACTIVE`
- `GET /api/ai/jobs/:id` → `{ status: 'queued'|'sending'|'painting'|'finishing'|'fitting'|'ready'|'failed', designId?, publicId?, refunded? }`
- `runJob(db, jobId, { generator })`: generator = live or mock by `AI_MODE`. Flow: transparent attempt → if `!hasUsefulAlpha` → one magenta attempt + `keyMagenta` → `rejectIfBad` (one automatic retry, then fail) → `fitToBox` → `finalize` → insert `ai_designs` (`public_id DH-<HOUSE>-<SPOT>-<serial6>`, sha256, params, owner) → `chargeHold` → `logEvent('ai_job_success')`. Any failure → `releaseHold` + `logEvent('ai_job_refund')`.
- `recoverStaleJobs(db, now)` runs at server start
- `GET /api/gallery` → `[{ id, publicId, spotId, thumb, createdAt, hidden, kind:'ai'|'standard' }]`; `POST /api/gallery/:id/hide`
- `POST /api/ai/mock-mode { mode }` (dev only)
- [ ] Step 1: Failing tests (mock generator):
  - Success → the balance drops by exactly 100 and the design appears in the gallery with an ID matching `/^DH-COTTAGE-[A-Z]+-\d{6}$/`
  - Mock `fail` → the balance is unchanged, `refunded: true`
  - Mock `timeout` (generator never resolves; fake clock past 90 s) → failed and refunded
  - **Same `Idempotency-Key` twice → same `jobId`, held once** (Review Focus 1)
  - **A `running` job 120 s old + `recoverStaleJobs` → failed, hold released** (Review Focus 2)
  - A 4th paid job in a day → `DAILY_LIMIT`; a free retry after 3 paid jobs → allowed, no charge; a second retry of the same job → `NOT_ALLOWED`
  - A second job while one is active → `JOB_ACTIVE`; Court spot → `NOT_ALLOWED`
- [ ] Step 2: FAIL → implement (in-process queue, concurrency 2, ≤50 a minute) → PASS. Commit.

### Task 4.4: AI UI: chips, the wait, keep or retry, gallery · *Sonnet*
**Files:** Create `src/game/AiCreate.jsx`, `src/game/Gallery.jsx`.
**Interfaces – Consumes:** 4.3 routes. **Produces:** `<AiCreate spotId onDone />`: chip groups from `ai.config.js` → Create (sends a fresh `crypto.randomUUID()` idempotency key per press) → stage text from `status`, announced in an `aria-live` region; a glowing placeholder on the spot; the user can close the panel (the job continues). Ready → preview on the yard + "Keep" (= equip, logs `ai_keep`) / "Free retry" (same chips, editable). Failed → "Something went wrong, your 100 pts are back." `<Gallery />` grid with ✨ AI tags, public IDs, "Yours · one of a kind", "Use in yard", "Hide", and "Blooming…" cards for running jobs.
- [ ] Step 1: Implement; poll every 2 s while a job runs. Step 2: Manual check with the DemoPanel mock modes success, fail and timeout. Commit.

### Task 4.5: LIVE GATE: confirm Seedream on our endpoint · *Lead, with Frank*
**Files:** Modify `02-design/problems-encountered.md` (3.1, 3.3), `shared/ai.config.js` (any parameter fixes).
- [ ] Step 1: **Ask Frank for approval for one call.** Run `node scripts/ai-smoke.mjs --approve --spot cottage-beds` (create the script: a single `generateImage` with the real key, saving the PNG and printing the latency, `reportedBackground` and `hasUsefulAlpha`).
- [ ] Step 2: If transparency or references fail, **ask again** before one magenta-fallback call.
- [ ] Step 3: Run one full in-app job with `AI_MODE=live` (**approval required**). Record latency, behaviour, and the price if shown in the console. Update the problems file. Commit.

---

## Phase 5: Living yard (Cottage and Farmhouse)
**Checkpoint 5 (Frank):** welcome chores reach Level 2 with a gnome. Skip a day → new chores and a capped mess; a visitor appears and is logged in the Journal.

### Task 5.1: XP, levels, keepsakes and curb stars · *Sonnet*
**Files:** Create `server/domain/xp.js`, `server/domain/curb.js`, `server/test/xp.test.js`.
**Interfaces – Produces:** `addXp(db, userId, amount, source) → { xp, level, levelUps:[{level, keepsake}] }` (chore XP capped at 60 per game day; other sources uncapped) · `levelFor(xp)` · `curbStars(db, userId, house) → 0–5` (filled spots in the current house, max 3, + 1 if today's chores are done, + 1 if all spots are filled and there's no mess) · hooks: the first `markRevealed` per design → +30; an album page (all 3 standard designs of a spot owned) → +40 once; star-up → +25; AI design success → +15.
- [ ] Step 1: Failing tests: `levelFor(59)=1, levelFor(60)=2, levelFor(1050)=8`; four chores of 20 in one day → 60 XP, not 80; L2 grants `gnome`; the album page fires once only; curb stars for 2 of 2 Cottage spots, chores done, no mess → 4 (2 + 1 + 1).
- [ ] Step 2: FAIL → implement → PASS. Commit.

### Task 5.2: Chores (welcome, daily, moments, time away) · *Sonnet*
**Files:** Create `server/domain/chores.js`, `server/routes/life.js`, `src/game/ChoreLayer.jsx`, `server/test/chores.test.js`; add the chore pool to `game.config.js`.
**Interfaces – Produces:** `gameDay(user, now) → 'YYYY-MM-DD'` (`GAME_TZ` + `day_offset`) · `choresFor(db, userId, sceneId, now) → [{ id, type, anchor, xp }]` (welcome 3 on the first visit; otherwise 2–3 from the pool, seeded per day; mess items = min(days away, 5), at least 0) · `completeChore(db, userId, choreId, now) → { xp, levelUps }` (rejects a repeat in the same game day with `ALREADY_DONE`) · `momentFor(db, userId, now)` (≤1 per visit, deterministic per day; free to miss) · `GET /api/life/:sceneId`, `POST /api/life/chores/:id`. `<ChoreLayer>` buttons on the anchors, with tap and press-and-hold variants and a sparkle on completion.
- **Droopy new plants:** a spot unlocked in the last 3 game days has a `water` chore. Watering it on 2 different game days sets `bloomed = 1` on `unlocked_spots` (+20 XP each, chore cap applies). The UI shows the plant layer with the `.droopy` class (slight desaturate and 2° tilt) until bloomed, then plays a bloom animation once.
- [ ] Step 1: Failing tests: first visit → 3 welcome chores, and completing them → Level 2; a newly unlocked flower-bed spot watered on day 1 and day 2 → `bloomed` true, while watering twice on day 1 → `ALREADY_DONE`; **the same chore twice in one game day → `ALREADY_DONE`; after `skip-day` → allowed** (Review Focus 4); 10 days away → 5 mess items, not 10; Manor scene → `[]`.
- [ ] Step 2: FAIL → implement → PASS. Step 3: UI manual check. Commit.

### Task 5.3: Visitors and Journal · *Sonnet*
**Files:** Create `server/domain/visitors.js`, `src/game/VisitorLayer.jsx`, `src/game/Journal.jsx`, `server/test/visitors.test.js`.
**Interfaces – Produces:** `visitorsFor(db, userId, sceneId, now, rng) → [visitorId]` using spec §11.15 conditions (robin: feeder filled today; butterflies: flower-bed design equipped in the scene; cat: Farmhouse seating + no mess; hedgehog: Farmhouse garden beds; bluebird: curb ≥3; fox: level ≥5 and `rng() < 0.2`) · `meetVisitor(db, userId, visitorId) → { xp, firstTime }` (+20 XP on the first meeting) · `GET /api/visitors` (journal: met and silhouettes with hints) · `POST /api/visitors/:id/meet`.
- **Ornaments:** `<VisitorLayer>` also draws the user's keepsake ornaments at the scene's `anchors.ornaments` (the first 2 earned, in level order); frames and titles are shown in the Journal and used by the share card.
- [ ] Step 1: Failing tests for each condition true and false; fox with `rng = () => 0.1` appears, with `0.5` it doesn't; the second meeting → 0 XP.
- [ ] Step 2: FAIL → implement → PASS → UI. Commit.

### Task 5.4: Team art batch (GATED) · *Haiku runs the script; Frank approves*
**Files:** Create `scripts/generate-art.mjs`, `shared/art-batch.json` (about 20 items: 6 visitors, 6 ornaments, leaves, weeds, puddle, feeder, fog Manor, fog Estate, watering-can sparkle, frame "Garden", frame "Golden Hour"; prompts from `prompt-templates.md` §5).
- [ ] Step 1: `--dry-run` prints all requests (no cost). Lead reviews the prompts.
- [ ] Step 2: **With Frank's approval: one item** (`--approve --only robin`). Frank checks the style.
- [ ] Step 3: **With approval: the rest of the batch.** Run through `postprocess` (alpha check or magenta key, trim) into `public/exterior/props/`. Until the art lands, the UI falls back to emoji.
- [ ] Step 4: Commit the script, config and the approved images' manifest entries.

---

## Phase 6: Share and admin
**Checkpoint 6 (Frank):** the share card shows the yard, the frame, the house name, "Frank" and `FRANK-DH`; the admin page can hide an AI design.

### Task 6.1: Share card · *Sonnet*
**Files:** Create `src/game/ShareButton.jsx`, `src/game/shareCard.js`, `server/routes/share.js`.
**Interfaces – Produces:** `renderShareCard({ sceneLayers, frame, houseName, firstName, referralCode, link }) → Promise<Blob>` (canvas 1200×630, layers drawn in order, footer text "Join me at Down Home: {link}"). `<ShareButton>` uses `navigator.share({ files })` when `navigator.canShare` allows, otherwise downloads `down-home-yard.png`. `POST /api/share` logs `share_card`.
- [ ] Step 1: Implement; the referral link is `https://downhomebedding.com/r/{referralCode}` (placeholder from config). Step 2: Manual check on the laptop (download) and over the tunnel on a phone (share sheet). Commit.

### Task 6.2: Admin review page · *Haiku*
**Files:** Create `server/routes/admin.js`, `src/dev/AdminDesigns.jsx` (route `#/dev/admin`).
**Interfaces – Produces:** `GET /api/admin/designs` (all AI designs with params), `POST /api/admin/designs/:id/hide` (hidden from every gallery and unequipped; the original file is kept). Guarded by `ADMIN_TOKEN` from `.env` (header `X-Admin-Token`).
- [ ] Step 1: Failing test: hide → the owner's gallery no longer lists it and the spot falls back to its previous standard design; a missing token → 401. Step 2: implement → PASS. Commit.

---

## Phase 7: Demo readiness
**Checkpoint 7 (Frank):** a full rehearsal of the demo script on the laptop and the phone.

### Task 7.1: End-to-end, accessibility and weight checks · *Sonnet + Playwright plugin*
**Files:** Create `e2e/demo.spec.js`, `playwright.config.js` (projects: Desktop Chrome, Pixel 7, iPhone 13).
- [ ] Step 1: `demo.spec.js` runs the demo script with `AI_MODE=mock`: reset → welcome chores → Level 2 → $120 order → the Cottage path unlocks → reveal → pick → buy a second design → swap → AI Create (success) → Keep → mock fail → refund text shown → skip day → a robin after filling the feeder → share (download path) → gallery shows the ID.
- [ ] Step 2: The test asserts: no console errors; every interactive element has an accessible name; with `reducedMotion: 'reduce'` no element has a running CSS animation; after `page.evaluate(() => window.dispatchEvent(new Event('blur')))` the animations are paused.
- [ ] Step 3: Weight: `npm run build` → the main chunk does not include `ExteriorGame` (assert from the manifest). Record the chunk sizes in the README.
- [ ] Step 4: Run `npx playwright test` → PASS on all 3 projects. Commit.

### Task 7.2: Tunnel, README, docs and final review · *Haiku (docs) + Lead (review)*
**Files:** Modify `README.md`, `02-design/problems-encountered.md`, `shared/decision-log.md` (in `first docs/shared/`).
- [ ] Step 1: README: `npm run dev:all`, `VITE_FEATURE_YARD=1`, `AI_MODE`, and the tunnel command (`cloudflared tunnel --url http://localhost:5173`) with the note to add the tunnel host to Vite's `server.allowedHosts`.
- [ ] Step 2: Update the problems list with anything found during the build. Log the build decisions (spec §11 calls) in the decision log as "Pending".
- [ ] Step 3: Lead: whole-branch review (`superpowers:requesting-code-review`), with a security focus on the key handling, the admin guard and the demo routes disabled in production. Fix the findings. Final commit.

---

## Model and gating summary
| Phase | Tasks | Model | Human gate |
|---|---|---|---|
| 0 | 0.1, 0.2 | Sonnet, Haiku | Checkpoint 0 |
| 1 | 1.1, 1.2 | Haiku, Sonnet | Checkpoint 1 (placements look right) |
| 2 | 2.1, 2.2 | Sonnet | – |
| 3 | 3.1–3.3 | Sonnet | Checkpoint 3 |
| 4 | 4.1–4.4, **4.5** | Sonnet, Lead | **Per-call Seedream approval** |
| 5 | 5.1–5.3, **5.4** | Sonnet, Haiku | **Batch approval (1 test, then the rest)** |
| 6 | 6.1, 6.2 | Sonnet, Haiku | Checkpoint 6 |
| 7 | 7.1, 7.2 | Sonnet, Haiku, Lead | Rehearsal |

**Order:** 0 → 1.1 → (1.2 ∥ 2.1) → 2.2 → 3 → 4 → 5 → 6 → 7. Task 2.2 needs the `spots` list from 1.1. Task 2.1 and the placement tool (1.2) touch different files, so they can run in parallel. Inside Phase 5, Tasks 5.2 and 5.3 depend on 5.1. Phase 4's mock work (4.1–4.4) doesn't wait for 4.5's live gate.
