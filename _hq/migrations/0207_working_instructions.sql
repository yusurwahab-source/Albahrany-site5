-- T-032: what a person said about an answer, and the working instructions the owner taught, in versions.
ALTER TABLE lessons ADD COLUMN owner_id TEXT REFERENCES users(id);   -- who said it; the words are shown to nobody else
ALTER TABLE lessons ADD COLUMN role TEXT;                            -- the employee whose answer it was

CREATE TABLE role_instructions (
  role TEXT NOT NULL REFERENCES roles_registry(name),   -- executive_orchestrator = for all work
  version INTEGER NOT NULL,
  lines TEXT NOT NULL,                                  -- JSON: every instruction of this version, in the owner's words
  base_version INTEGER NOT NULL DEFAULT 0,              -- the version it was made from and tested against; 0 = none
  status TEXT NOT NULL CHECK (status IN ('proposed','tested','active','replaced','rolled_back','rejected')),
  eval_result TEXT,                                     -- JSON: outcomes of the old and the new version on the same requests
  proposed_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  decided_by TEXT REFERENCES users(id),
  decided_at TEXT,
  PRIMARY KEY (role, version)
);
CREATE UNIQUE INDEX role_instructions_active ON role_instructions(role) WHERE status = 'active';
