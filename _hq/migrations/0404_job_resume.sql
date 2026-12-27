-- Long jobs that survive a failure (T-021). A job is one row; each run of it in a sandbox is an attempt.
ALTER TABLE exec_jobs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1;
ALTER TABLE exec_jobs ADD COLUMN base_usd REAL NOT NULL DEFAULT 0;   -- cost of the earlier attempts, part of usd
ALTER TABLE exec_jobs ADD COLUMN resume_after TEXT;                  -- waiting for the next attempt until then
ALTER TABLE exec_jobs ADD COLUMN starting_at TEXT;                   -- a next attempt was asked for and has not reported back
ALTER TABLE exec_jobs ADD COLUMN role TEXT;                          -- the digital employee whose work this is
ALTER TABLE exec_job_files ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1;  -- 1: sent with every attempt; above: handed over to that attempt only
ALTER TABLE exec_job_files ADD COLUMN r2_key TEXT;                   -- where a file that is no document version is read from again
ALTER TABLE exec_job_files ADD COLUMN mime TEXT;
ALTER TABLE exec_artifacts ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1;

-- Finished earlier attempts: what went wrong, and whether the runtime's copies are gone.
CREATE TABLE exec_attempts (
  job_id TEXT NOT NULL REFERENCES exec_jobs(id),
  n INTEGER NOT NULL,
  ref TEXT,
  error TEXT,
  usd REAL NOT NULL,
  ended_at TEXT NOT NULL,
  cleanup TEXT NOT NULL CHECK (cleanup IN ('none','pending','done','kept')),
  PRIMARY KEY (job_id, n)
);
