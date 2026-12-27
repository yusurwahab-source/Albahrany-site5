-- T-035: one row per day's backup. It describes the copies, so it is not part of them.
CREATE TABLE backups (
  day TEXT PRIMARY KEY,                       -- UTC date, also the folder: backups/<day>/
  status TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  position TEXT NOT NULL DEFAULT '{}',        -- where to go on, and the files written so far (JSON)
  attempts INTEGER NOT NULL DEFAULT 0,        -- tries since the last file was written
  lease TEXT NOT NULL DEFAULT '',             -- the one run allowed to write now, until when
  started_at TEXT NOT NULL,
  finished_at TEXT,
  row_count INTEGER,
  bytes INTEGER,
  error TEXT
);
