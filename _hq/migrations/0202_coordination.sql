-- T-025: what depends on what, and which of it needs a review after an approved source changed.
CREATE TABLE dependencies (
  id TEXT PRIMARY KEY,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('document','memory_record','task')),   -- what was built
  item_id TEXT NOT NULL,
  on_kind TEXT NOT NULL CHECK (on_kind IN ('document','memory_record')),               -- on what
  on_id TEXT NOT NULL,
  on_version TEXT,                          -- the document version it was built on, or last reviewed against
  added_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (item_kind, item_id, on_kind, on_id)
);
CREATE INDEX dependencies_on ON dependencies(on_kind, on_id);

CREATE TABLE review_flags (
  id TEXT PRIMARY KEY,
  item_kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  cause_kind TEXT NOT NULL,
  cause_id TEXT NOT NULL,
  cause_key TEXT NOT NULL,                  -- one change flags an item once
  what TEXT NOT NULL,                       -- what changed, in words
  via_kind TEXT,                            -- the item between, NULL when it depends on the source itself
  via_id TEXT,
  visibility TEXT NOT NULL,                 -- the narrowest of everything on the way
  owner_id TEXT REFERENCES users(id),
  changed_by TEXT REFERENCES users(id),
  task_id TEXT REFERENCES tasks(id),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE (item_kind, item_id, cause_key)
);
CREATE INDEX review_flags_open ON review_flags(resolved_at, task_id);

-- change events already looked at; nothing depended on anything before this migration
CREATE TABLE coordination_events (event_id TEXT PRIMARY KEY);
INSERT INTO coordination_events SELECT id FROM events WHERE type IN ('document.state_recorded','document.state_withdrawn','memory.approved','memory.superseded');
-- the lease of the running pass, and the internal reviews already sent
CREATE TABLE coordination_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO coordination_state VALUES ('lease', '');

INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('feature.internal_review', 'false', '2026-12-27T00:00:00Z');   -- off until the owner switches it on
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["check_coordination","link_items","show_links"]')) WHERE name = 'coordination_officer';
