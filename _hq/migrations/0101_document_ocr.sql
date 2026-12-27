-- Stream A (documents). Additive only.

-- Where a version's text came from: file (its own text), or ocr (at least one page was read from its picture).
ALTER TABLE document_versions ADD COLUMN text_source TEXT NOT NULL DEFAULT 'file';

-- Every page whose text was read by OCR. A passage of such a page is never shown as the file's own text.
CREATE TABLE document_ocr (
  version_id TEXT NOT NULL REFERENCES document_versions(id),
  page INTEGER NOT NULL,             -- 0 for a picture
  confidence REAL NOT NULL,          -- 0-100, as the OCR program states it
  engine TEXT NOT NULL,
  added_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (version_id, page)
);
