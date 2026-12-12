-- Internal staff workspace (/workspace/): project folders, files and one checklist per project.
-- Temporary, until the company's own management system replaces it. Files live in the private R2
-- bucket bound as WS; this database only holds names, places and the checklists.

-- A folder with parent_id NULL is a project.
CREATE TABLE ws_folders (
  id          INTEGER PRIMARY KEY,
  parent_id   INTEGER REFERENCES ws_folders (id),
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL
);
CREATE INDEX ws_folders_parent ON ws_folders (parent_id, name);

CREATE TABLE ws_files (
  id          INTEGER PRIMARY KEY,
  folder_id   INTEGER NOT NULL REFERENCES ws_folders (id),
  name        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  type        TEXT NOT NULL DEFAULT '',
  r2_key      TEXT NOT NULL UNIQUE,     -- private bucket only; never a public URL
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  deleted_at  TEXT,                     -- set = in the trash (only the administrator deletes for good)
  deleted_by  TEXT
);
CREATE INDEX ws_files_folder ON ws_files (folder_id, deleted_at, name);

-- large files are sent in parts; this remembers an unfinished upload until it is completed or abandoned
CREATE TABLE ws_uploads (
  id          TEXT PRIMARY KEY,         -- R2 multipart upload id
  r2_key      TEXT NOT NULL UNIQUE,
  folder_id   INTEGER NOT NULL REFERENCES ws_folders (id),
  name        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  type        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL
);

CREATE TABLE ws_checklist (
  id          INTEGER PRIMARY KEY,
  project_id  INTEGER NOT NULL REFERENCES ws_folders (id),
  text        TEXT NOT NULL,
  done        INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT NOT NULL
);
CREATE INDEX ws_checklist_project ON ws_checklist (project_id, done, id);
