-- Workspace V2 Phase 2 (docs/workspace-v2/concepts_brief.md D2 and D2b). Additive only.

-- File index card (D2b): category and an optional description. Existing files stay unclassified.
-- ai_ok = «ملف معتمد — متاح لست مها»: off by default, so no existing file reaches the assistant.
ALTER TABLE ws_files ADD COLUMN category TEXT;
ALTER TABLE ws_files ADD COLUMN description TEXT;
ALTER TABLE ws_files ADD COLUMN ai_ok INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ws_files ADD COLUMN ai_ok_by TEXT;
ALTER TABLE ws_files ADD COLUMN ai_ok_at TEXT;
CREATE INDEX ws_files_ai ON ws_files (ai_ok, deleted_at);
CREATE INDEX ws_files_category ON ws_files (category, deleted_at);

-- No two live files with the same name in one folder, and no two folders with the same name under
-- one parent (projects: under none). Production and staging were checked for duplicates first
-- (none on 2026-12-12). The code already avoids clashes; these catch two requests racing.
CREATE UNIQUE INDEX ws_files_live_name ON ws_files (folder_id, name COLLATE NOCASE) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX ws_folders_unique_name ON ws_folders (IFNULL(parent_id, 0), name COLLATE NOCASE);

-- One lock for every folder move, so two crossing moves cannot build a loop (D2).
CREATE TABLE ws_locks (
  name   TEXT PRIMARY KEY,
  until  INTEGER NOT NULL                  -- expiry in unix milliseconds, with a random tail (the holder's token)
);

-- A file copy in progress: the new R2 object is recorded before it is written, so the daily
-- tidy-up can remove one left behind by a dropped connection.
CREATE TABLE ws_copies (
  r2_key      TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL
);
