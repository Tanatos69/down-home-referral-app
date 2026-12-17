-- The whole game state. The server is authoritative: the client only sends intents.
-- Applied on every start, so every statement is idempotent (create ... if not exists).
-- This POC has no migrations: "create table if not exists" never changes a table that
-- already exists. After editing a table here, delete server/data.db; the next start
-- recreates it (and re-seeds the mock member). The one exception: a column added to a table
-- that shipped before it is also listed in ADDED_COLUMNS (server/db/index.js), which adds it
-- to an existing data.db on start, so the database of a running demo keeps working.
-- Times are UTC text from sqlite's datetime('now'). "Game days" (YYYY-MM-DD, GAME_TZ plus
-- the user's day_offset) are stored as plain text next to the rows they gate.

-- One mock member for now. point_balance, total_earned and blooms are the
-- running balances; the ledgers below record every change. point_balance may go
-- negative (a return after the points were spent); blooms and total_earned may not.
create table if not exists users (
  id            integer primary key,
  first_name    text    not null,
  referral_code text    not null unique,
  point_balance integer not null default 0,
  total_earned  integer not null default 0 check (total_earned >= 0),
  blooms        integer not null default 0 check (blooms >= 0),
  day_offset    integer not null default 0, -- demo "skip a day"
  last_visit    text,                       -- game day of the last yard visit
  created_at    text    not null default (datetime('now'))
);

-- Point changes and AI holds. A hold is a row with hold_state 'active' that is
-- later 'charged' or 'released'. Available balance = point_balance - active holds.
-- point_balance = sum of the rows with no hold_state - sum of the 'charged' holds.
create table if not exists points_ledger (
  id         integer primary key,
  user_id    integer not null references users (id),
  kind       text    not null,  -- order, friend_join, friend_order, return, redeem, ai_hold, ...
  amount     integer not null,  -- signed for normal rows, positive size of the hold for holds
  hold_state text check (hold_state in ('active', 'charged', 'released')),
  ref        text,              -- order id, job id, ...
  game_day   text,              -- friend_join rows: the game day (the monthly limit counts them)
  created_at text    not null default (datetime('now'))
);

-- blooms = sum of amount. A change is written as what was actually applied: a return
-- that would take blooms below 0 records only the part that was there.
create table if not exists blooms_ledger (
  id         integer primary key,
  user_id    integer not null references users (id),
  amount     integer not null,  -- signed
  reason     text    not null,
  ref        text,
  created_at text    not null default (datetime('now'))
);

-- Spots the member has unlocked. revealed: the reveal animation has played.
-- bloomed: a newly planted spot was watered on 2 different days.
create table if not exists unlocked_spots (
  user_id     integer not null references users (id),
  spot_id     text    not null,
  revealed    integer not null default 0,
  bloomed     integer not null default 0,
  unlocked_at text    not null default (datetime('now')),
  primary key (user_id, spot_id)
);

-- The design currently shown in each spot. design_ref is a standard option id or an ai_designs id.
create table if not exists equipped (
  user_id    integer not null references users (id),
  spot_id    text    not null,
  design_ref text    not null,
  primary key (user_id, spot_id)
);

-- Every design a member can use: the free pick, bought designs and their own AI designs.
create table if not exists owned_designs (
  user_id       integer not null references users (id),
  design_ref    text    not null,
  spot_id       text    not null,
  source        text    not null check (source in ('design', 'ai')),
  ever_equipped integer not null default 0, -- for the AI keep rate
  acquired_at   text    not null default (datetime('now')),
  primary key (user_id, design_ref)
);

-- Gallery of AI designs. Original files are never overwritten.
create table if not exists ai_designs (
  id         integer primary key,
  ulid       text    not null unique,
  public_id  text    not null unique, -- DH-<HOUSE>-<SPOT>-<serial6>
  owner_id   integer not null references users (id),
  spot_id    text    not null,
  sha256     text    not null,
  files      text    not null,        -- JSON: stored file names (finalize's `files`)
  params     text    not null,        -- JSON: chips, prompt, mode, box, baseRef, attempts
  hidden     integer not null default 0,
  created_at text    not null default (datetime('now'))
);

-- One AI generation. status: queued, sending, painting, finishing, fitting, then ready or
-- failed. A paid job (retry_of null) holds points; a free retry (retry_of = the paid job) holds
-- none. game_day: the member's game day when it was created (the daily limit counts it).
-- base_ref: the design that was restyled (what was on show then). error: a short code.
-- refunded: the held points were released. Added later (ADDED_COLUMNS): game_day, base_ref.
create table if not exists ai_jobs (
  id              text    primary key,
  user_id         integer not null references users (id),
  spot_id         text    not null,
  idempotency_key text    not null,
  status          text    not null default 'queued',
  chips           text    not null default '{}', -- JSON
  retry_of        text    references ai_jobs (id),
  hold_id         integer references points_ledger (id),
  design_id       integer references ai_designs (id),
  error           text,
  refunded        integer not null default 0,
  game_day        text,
  base_ref        text,
  created_at      text    not null default (datetime('now')),
  updated_at      text    not null default (datetime('now')),
  unique (user_id, idempotency_key)
);

-- Chores completed. One row per chore per game day.
create table if not exists chores (
  id           integer primary key,
  user_id      integer not null references users (id),
  game_day     text    not null,
  chore_id     text    not null,
  status       text    not null default 'done',
  completed_at text    not null default (datetime('now')),
  unique (user_id, game_day, chore_id)
);

-- XP never goes down and is never spent. Level = thresholds applied to the sum.
create table if not exists xp_ledger (
  id         integer primary key,
  user_id    integer not null references users (id),
  amount     integer not null,
  source     text    not null,
  game_day   text,
  created_at text    not null default (datetime('now'))
);

create table if not exists keepsakes (
  user_id    integer not null references users (id),
  keepsake   text    not null,
  level      integer not null,
  granted_at text    not null default (datetime('now')),
  primary key (user_id, keepsake)
);

create table if not exists visitors_met (
  user_id    integer not null references users (id),
  visitor_id text    not null,
  met_at     text    not null default (datetime('now')),
  primary key (user_id, visitor_id)
);

-- Analytics, kept on our own server.
create table if not exists events (
  id         integer primary key,
  user_id    integer references users (id),
  name       text    not null,
  data       text    not null default '{}', -- JSON
  created_at text    not null default (datetime('now'))
);
