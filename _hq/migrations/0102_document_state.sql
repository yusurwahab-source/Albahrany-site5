-- Stream A (documents). Additive only.

-- Who a price document goes from and to: outgoing (from us), incoming (to us), NULL when nothing in it says so.
ALTER TABLE documents ADD COLUMN direction TEXT;

-- The text of one version is read often; the core table has no index for it.
CREATE INDEX document_chunks_version ON document_chunks(version_id, seq);

-- What proves that a version was sent or approved. A file name, a date or a stamp is never a proof.
CREATE TABLE document_states (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES document_versions(id),
  state TEXT NOT NULL CHECK (state IN ('sent','approved')),
  at TEXT,                                  -- when it happened, NULL when not known
  source TEXT NOT NULL,                     -- person, message
  evidence TEXT NOT NULL,
  added_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  withdrawn_at TEXT                         -- the record was a mistake or replaced
);
CREATE INDEX document_states_version ON document_states(version_id);
