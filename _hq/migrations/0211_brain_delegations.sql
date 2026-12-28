-- Stream B (brain). Additive only.
-- One row per piece of work the coordinator hands to an employee. goal is one of a fixed list of words, never what the
-- person wrote; sources are version ids; output_id points at what was really made. The unique key makes a repeated run
-- of the same message find the work that was done instead of paying for it again.
CREATE TABLE brain_delegations (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  parent_id TEXT,
  from_role TEXT NOT NULL,
  role TEXT NOT NULL,
  goal TEXT NOT NULL,
  sources TEXT NOT NULL DEFAULT '[]',
  budget_usd REAL NOT NULL DEFAULT 0,
  usd REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'handed' CHECK (status IN ('handed','working','done','failed','refused')),
  code TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  output_id TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  UNIQUE (message_id, role, goal)
);
CREATE INDEX idx_brain_delegations_at ON brain_delegations (created_at);
-- What an employee made. kind 'ref' points at something kept elsewhere (a reply, a task); others hold the result itself.
-- It is as private as its sources: owner_id is set for work made from one person's private files.
CREATE TABLE brain_outputs (
  id TEXT PRIMARY KEY,
  delegation_id TEXT NOT NULL REFERENCES brain_delegations(id),
  kind TEXT NOT NULL CHECK (kind IN ('versions','comparison','check','review','ref')),
  body TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'restricted' CHECK (visibility IN ('private','shared','restricted')),
  owner_id TEXT,
  created_at TEXT NOT NULL
);
