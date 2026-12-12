-- Workspace V2 Phase 3: the shared company agenda (docs/workspace-v2/concepts_brief.md D3) and
-- optional phone notifications (owner decision 2: Web Push, VAPID, payload-less).

CREATE TABLE ws_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  title           TEXT NOT NULL,
  category        TEXT NOT NULL DEFAULT 'other',  -- key from src/lib/agenda.js EVENT_CATEGORIES
  project_id      INTEGER,                        -- optional project (a top-level ws_folders row)
  location        TEXT,
  description     TEXT,
  all_day         INTEGER NOT NULL DEFAULT 0,
  start_at        TEXT,                           -- timed events: UTC instants (ISO)
  end_at          TEXT,                           --   optional end
  start_date      TEXT,                           -- all-day events: Baghdad calendar dates (YYYY-MM-DD)
  end_date        TEXT,                           --   exclusive end
  span_start      TEXT NOT NULL,                  -- every event as a UTC span, for range queries
  span_end        TEXT NOT NULL,
  remind_minutes  INTEGER,                        -- NULL = no reminder
  remind_at       TEXT,                           -- UTC instant the reminder opens (inside the workspace)
  push_at         TEXT,                           -- UTC instant the phone notification goes out (all-day: 08:00 the day before, not midnight)
  reminded_at     TEXT,                           -- phone notification sent for this push_at
  status          TEXT NOT NULL DEFAULT 'active', -- active | cancelled (never deleted by staff)
  source          TEXT NOT NULL DEFAULT 'manual',
  created_at      TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  updated_by      TEXT NOT NULL,
  cancelled_at    TEXT,
  cancelled_by    TEXT
);
CREATE INDEX ws_events_span ON ws_events (span_start, span_end);
CREATE INDEX ws_events_remind ON ws_events (remind_at) WHERE remind_at IS NOT NULL;
CREATE INDEX ws_events_push ON ws_events (push_at) WHERE push_at IS NOT NULL AND reminded_at IS NULL;
CREATE INDEX ws_events_project ON ws_events (project_id);

-- One row per device that turned phone notifications on. Pushes carry no data (no message
-- encryption needed): the service worker asks the Worker for the reminder text over the signed-in
-- session. Only the push service address is kept.
CREATE TABLE ws_push_subs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  email       TEXT NOT NULL,
  endpoint    TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL,
  last_ok_at  TEXT,
  fails       INTEGER NOT NULL DEFAULT 0,
  test_at     TEXT                                -- a test notification was asked for
);
CREATE INDEX ws_push_subs_email ON ws_push_subs (email);
