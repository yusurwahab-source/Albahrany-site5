-- Workspace V2, Phase 5 (brief D7): Maha's suggestions from saved (★) chat messages.
-- Additive only. A suggestion is never an action: an employee accepts it (a pre-filled form they still
-- save themselves) or dismisses it. Ordinary messages are never used.

-- each saved message (and its transcript) is considered once; a changed text is considered again
CREATE TABLE ws_ai_processed (
  message_id    INTEGER PRIMARY KEY,
  content_hash  TEXT NOT NULL,
  processed_at  TEXT NOT NULL
);

CREATE TABLE ws_ai_suggestions (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL,              -- event | memory
  project_id  INTEGER,                    -- the message's project
  message_id  INTEGER NOT NULL,           -- the saved message it came from (deleted with it when un-saved)
  message_at  TEXT NOT NULL,              -- that message's created_at (a reused id cannot point to the wrong message)
  payload     TEXT NOT NULL,              -- JSON: the proposed event or memory draft (checked on the server)
  status      TEXT NOT NULL DEFAULT 'pending', -- pending | accepted | dismissed
  created_at  TEXT NOT NULL,
  decided_by  TEXT,
  decided_at  TEXT
);
CREATE INDEX ws_ai_suggestions_pending ON ws_ai_suggestions (status, project_id);
CREATE INDEX ws_ai_suggestions_message ON ws_ai_suggestions (message_id);
