-- Workspace V2 Phase 4: corporate memory (docs/workspace-v2/concepts_brief.md D4, D5, D8).
-- D1 is the only authority; approved records with storage = 'github' are mirrored one way to a
-- private GitHub repository (src/lib/memory-sync.js).

CREATE TABLE mem_records (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  uid              TEXT NOT NULL UNIQUE,            -- ULID; also the GitHub file name
  scope            TEXT NOT NULL,                   -- company | project
  project_id       INTEGER,                         -- project records: the top-level ws_folders row
  project_uid      TEXT,                            -- that project's stable uid (mem_projects)
  area             TEXT NOT NULL,                   -- repository folder; fixed once created
  type             TEXT NOT NULL,                   -- src/lib/memory.js TYPES
  storage          TEXT NOT NULL DEFAULT 'github',  -- github | workspace (D1 only, really deletable)
  status           TEXT NOT NULL DEFAULT 'active',  -- active | superseded | obsolete
  current_version  INTEGER,                         -- the approved version that answers questions
  supersedes       TEXT,                            -- uid this record replaces (applied on its first approval)
  superseded_by    TEXT,
  obsolete_at      TEXT,
  obsolete_by      TEXT,
  source_ref       TEXT NOT NULL DEFAULT 'manual',  -- manual | chat:<id>@<created_at> | file:… | event:… | ai:…
  original_author  TEXT NOT NULL,
  search_text      TEXT NOT NULL DEFAULT '',        -- normalised title, tags and body of the approved version
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  -- GitHub mirror
  sync_state       TEXT NOT NULL DEFAULT 'none',    -- none | queued | synced | failed | blocked | drift
  sync_blob        TEXT,                            -- git blob sha of the content to mirror
  synced_blob      TEXT,                            -- git blob sha last written to GitHub
  synced_at        TEXT,
  sync_attempts    INTEGER NOT NULL DEFAULT 0,
  sync_error       TEXT,
  scan_ok_by       TEXT,                            -- an approver confirmed the content scan's matches
  scan_ok_version  INTEGER
);
CREATE INDEX mem_records_scope ON mem_records (scope, project_id, status);
-- one company profile record ever: it has one fixed file (company/profile.md)
CREATE UNIQUE INDEX mem_records_profile ON mem_records (type) WHERE type = 'profile';
CREATE INDEX mem_records_sync ON mem_records (sync_state) WHERE sync_state IN ('queued', 'failed', 'drift');

CREATE TABLE mem_versions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id      INTEGER NOT NULL,
  version        INTEGER NOT NULL,
  title          TEXT NOT NULL,
  body           TEXT NOT NULL,
  tags           TEXT NOT NULL DEFAULT '',          -- comma separated
  certainty      TEXT NOT NULL,                     -- confirmed | decision | suggestion | opinion | uncertain
  type           TEXT NOT NULL,
  status         TEXT NOT NULL,                     -- draft | pending | approved | rejected
  author         TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  decided_by     TEXT,
  decided_at     TEXT,
  decision_note  TEXT,
  UNIQUE (record_id, version)
);
CREATE INDEX mem_versions_status ON mem_versions (status, record_id);

-- A project gets a stable uid with its first memory record; GitHub paths use it, never the name.
CREATE TABLE mem_projects (
  project_id  INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE
);
