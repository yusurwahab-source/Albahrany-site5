-- Stream A (documents). Additive only.

-- How the kind was decided, who issued the document, and which files are revisions of one another.
ALTER TABLE documents ADD COLUMN kind_evidence TEXT NOT NULL DEFAULT '[]';   -- JSON list of short statements
ALTER TABLE documents ADD COLUMN group_key TEXT;                             -- NULL: never merged automatically
CREATE INDEX documents_group ON documents(project_id, kind, group_key);

ALTER TABLE document_versions ADD COLUMN revision INTEGER;       -- comparable rank of version_label
ALTER TABLE document_versions ADD COLUMN date_source TEXT;       -- document, file_name
ALTER TABLE document_versions ADD COLUMN modified_at TEXT;       -- the file's own modification time, when known
ALTER TABLE document_versions ADD COLUMN text_note TEXT;         -- what could not be read, and why

-- Every place the same bytes were found or sent from.
CREATE TABLE document_sources (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES document_versions(id),
  file_name TEXT NOT NULL,
  source_path TEXT,
  added_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX document_sources_version ON document_sources(version_id);

-- Suppliers, clients and brands named in a document (the project is documents.project_id).
CREATE TABLE document_links (
  document_id TEXT NOT NULL REFERENCES documents(id),
  entity_id TEXT NOT NULL REFERENCES entities(id),
  confidence TEXT NOT NULL DEFAULT 'unverified',
  created_at TEXT NOT NULL,
  PRIMARY KEY (document_id, entity_id)
);
CREATE INDEX document_links_entity ON document_links(entity_id);

-- Search index over normalised text (Arabic spelling variants, article and digits folded).
-- One row per chunk, plus one row per version (chunk_id NULL) with its file name and project.
CREATE VIRTUAL TABLE document_search USING fts5(text, version_id UNINDEXED, chunk_id UNINDEXED, tokenize='unicode61');
