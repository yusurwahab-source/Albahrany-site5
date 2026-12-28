-- Transactions («المعاملات») inside a project: one line of work with a client (the lift, the air
-- conditioning, ...) followed from the client's request to the contract and the handover.
-- A step is recorded only by a person, with the date and the name they state: nothing here is
-- guessed from the files. A step that is not recorded is simply not known.

CREATE TABLE ws_deals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,   -- ids are never given to another transaction
  project_id  INTEGER NOT NULL REFERENCES ws_folders (id),
  folder_id   INTEGER,                             -- optional: the project's folder that holds its papers
  title       TEXT NOT NULL,
  ref         TEXT NOT NULL DEFAULT '',            -- the reference number written on the offer
  follow_up   TEXT,                                -- next follow-up, a Baghdad calendar date (YYYY-MM-DD)
  closed_at   TEXT,                                -- set = closed (kept, never deleted by staff)
  closed_by   TEXT,
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT NOT NULL
);
CREATE INDEX ws_deals_project ON ws_deals (project_id);

CREATE TABLE ws_deal_steps (
  deal_id      INTEGER NOT NULL REFERENCES ws_deals (id),
  step         TEXT NOT NULL,                      -- key from src/lib/deals.js STEPS
  on_date      TEXT,                               -- when it happened, as stated (YYYY-MM-DD); NULL = date not known
  by_name      TEXT NOT NULL DEFAULT '',           -- who did it, as stated
  note         TEXT NOT NULL DEFAULT '',
  recorded_at  TEXT NOT NULL,
  recorded_by  TEXT NOT NULL,
  PRIMARY KEY (deal_id, step)
);
