-- Company identities for documents (T-039): letterhead, footer, margins, colours. The pictures are in
-- R2; nothing of a real identity is in the repository. Approved only by the owner.
CREATE TABLE document_identities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  definition TEXT NOT NULL,       -- JSON as skills/company_docs reads it, without the status
  pictures TEXT NOT NULL,         -- JSON: [{ name, mime, bytes, sha256, r2_key }]
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','retired')),
  usual INTEGER NOT NULL DEFAULT 0,   -- 1: used when a job names no identity
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT,
  UNIQUE (name, version)
);
CREATE UNIQUE INDEX document_identities_approved ON document_identities(name) WHERE status = 'approved';
CREATE UNIQUE INDEX document_identities_usual ON document_identities(usual) WHERE usual = 1;
INSERT INTO permissions (role, action, scope) VALUES ('owner','identity.write','all'),
 ('owner','identity.read','all'), ('partner','identity.read','all'), ('staff','identity.read','all');
