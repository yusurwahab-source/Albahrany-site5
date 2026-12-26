-- Heavy lane (T-019): isolated jobs run by an exchangeable runtime. The limits and the money are
-- enforced by src/lib/exec/, so they hold whichever runtime does the work.

-- A runtime is where a job runs. provider = whose data policy and models apply to what is sent.
-- All start disabled: enabling one is the owner's decision (it can spend money and receives files).
CREATE TABLE exec_runtimes (
  name TEXT PRIMARY KEY,
  provider TEXT NOT NULL REFERENCES providers(name),
  enabled INTEGER NOT NULL DEFAULT 0,
  note TEXT
);
INSERT INTO exec_runtimes (name, provider, enabled, note) VALUES
 ('claude_managed_agents', 'anthropic', 0, 'Sandbox hosted by Anthropic. Needs ANTHROPIC_API_KEY, a budget and the owner''s approval.'),
 ('cloudflare_containers', 'anthropic', 0, 'Fallback inside our own Cloudflare account. Not built yet.'),
 ('mock', 'anthropic', 0, 'Tests and local development only; refused in production.');

CREATE TABLE exec_jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  goal TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','stopping','done','failed','stopped','refused')),
  stop_reason TEXT,               -- budget, time, cancelled, switched_off; or why it was refused
  error TEXT,
  runtime TEXT NOT NULL REFERENCES exec_runtimes(name),
  model TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('shared','restricted','private')),
  project_id TEXT REFERENCES entities(id),
  task_ref TEXT,
  network TEXT NOT NULL,          -- JSON: {"mode":"none"} | {"mode":"hosts","hosts":[...]} | {"mode":"open"}
  budget_usd REAL NOT NULL,
  usd REAL NOT NULL DEFAULT 0,    -- cost booked so far (same money as the rows in costs)
  cost_known INTEGER NOT NULL DEFAULT 1,  -- 0: the runtime gave no figure, so usd is an upper bound
  deadline_at TEXT NOT NULL,
  ref TEXT,                       -- JSON: the runtime's own ids for this job
  cursor TEXT,                    -- JSON: how far its progress was read
  summary TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  stopping_since TEXT,
  collect_tries INTEGER NOT NULL DEFAULT 0,
  cleanup TEXT NOT NULL DEFAULT 'none' CHECK (cleanup IN ('none','pending','done','kept')),
  lease TEXT,                     -- token of the one caller allowed to advance the job now
  lease_until TEXT,
  polled_at TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX exec_jobs_status ON exec_jobs(status);

-- Exactly what was handed to the sandbox: the audit answer to "what left the company for this job".
CREATE TABLE exec_job_files (
  job_id TEXT NOT NULL REFERENCES exec_jobs(id),
  seq INTEGER NOT NULL,
  name TEXT NOT NULL,
  version_id TEXT REFERENCES document_versions(id),
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (job_id, seq)
);
CREATE TABLE exec_progress (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES exec_jobs(id),
  at TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX exec_progress_job ON exec_progress(job_id, id);
CREATE TABLE exec_artifacts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES exec_jobs(id),
  remote_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT,
  r2_key TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  partial INTEGER NOT NULL DEFAULT 0,     -- 1 when the job did not finish normally
  created_at TEXT NOT NULL,
  UNIQUE (job_id, remote_id)
);
-- Long-lived objects a runtime creates once and reuses (an agent, an environment per network rule).
CREATE TABLE exec_refs (
  runtime TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (runtime, key)
);

-- Everybody sees the same company jobs (owner decision D-038); a private job stays with its owner.
-- Heavy jobs cost money, so staff do not start them (KG-01 may change this). For job.run, scope
-- 'all' also means cancelling somebody else's job.
INSERT INTO permissions (role, action, scope) VALUES
 ('owner','job.run','all'), ('partner','job.run','restricted'),
 ('owner','job.read','all'), ('partner','job.read','all'), ('staff','job.read','all');
