-- AI assistant for the staff workspace (Phase 2). The assistant only reads the workspace tables;
-- these tables hold what it wrote and what each call cost. Nothing here changes files, checklists,
-- messages or permissions.

-- Reports written by the assistant.
--   daily    one shared company summary per Baghdad day (made on schedule, reused by everyone)
--   project  the latest report for one project (only checklist, saved messages and file names go in)
--   chat     a summary of a project's chat. It never outlives the ordinary messages it read:
--            expires_at = the earliest expiry among them (at most 7 days). It is kept only when
--            an employee explicitly keeps it (kept_by / kept_at, expires_at NULL).
-- project_id has no foreign key on purpose: deleting a project deletes its reports in the same batch.
CREATE TABLE ws_ai_reports (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('daily', 'project', 'chat')),
  project_id  INTEGER,
  day         TEXT NOT NULL,              -- Baghdad date, YYYY-MM-DD
  body        TEXT NOT NULL,
  facts_hash  TEXT NOT NULL,              -- same records -> same hash -> the report is reused, no new call
  model       TEXT NOT NULL,              -- the Claude model, or 'reuse' when nothing had changed
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL,              -- 'schedule' or the employee's e-mail
  expires_at  TEXT,                       -- NULL = kept
  kept_by     TEXT,
  kept_at     TEXT
);
CREATE INDEX ws_ai_reports_kind ON ws_ai_reports (kind, project_id, id);
CREATE INDEX ws_ai_reports_expires ON ws_ai_reports (expires_at) WHERE expires_at IS NOT NULL;

-- One row per call to the Claude API (also failed ones): tokens, cost in millionths of a US dollar,
-- and the outcome. The monthly budget and the per-person daily limit are counted from here.
CREATE TABLE ws_ai_usage (
  id             INTEGER PRIMARY KEY,
  at             TEXT NOT NULL,
  month          TEXT NOT NULL,            -- YYYY-MM (UTC), for the monthly budget
  day            TEXT NOT NULL,            -- Baghdad date, for the daily limit per person
  kind           TEXT NOT NULL,            -- daily | project | chat | ask
  actor          TEXT NOT NULL,
  model          TEXT NOT NULL,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_micros    INTEGER NOT NULL DEFAULT 0,
  outcome        TEXT NOT NULL             -- ok, or the error code
);
CREATE INDEX ws_ai_usage_month ON ws_ai_usage (month);
CREATE INDEX ws_ai_usage_actor_day ON ws_ai_usage (actor, day);

-- Short locks, so a double tap or two people at once do not start the same report twice.
CREATE TABLE ws_ai_locks (
  name   TEXT PRIMARY KEY,
  until  INTEGER NOT NULL                  -- unix seconds
);
