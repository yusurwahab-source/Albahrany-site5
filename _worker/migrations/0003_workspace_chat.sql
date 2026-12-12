-- One group chat per workspace project. Ordinary messages are temporary: expires_at is set
-- (7 days after sending) and they are deleted after it. A message marked important has
-- expires_at NULL and is kept until someone unmarks it (which starts a new 7-day period).
CREATE TABLE ws_chat (
  id            INTEGER PRIMARY KEY,
  project_id    INTEGER NOT NULL REFERENCES ws_folders (id),
  rev           INTEGER NOT NULL,          -- changes on every insert or (un)mark: clients fetch only rev > their cursor
  cid           TEXT UNIQUE,               -- the sender's id for this message: a retried send is not stored twice
  author        TEXT NOT NULL,
  text          TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  expires_at    TEXT,                      -- NULL = important, kept
  important_by  TEXT,
  important_at  TEXT
);
CREATE INDEX ws_chat_project_rev ON ws_chat (project_id, rev);
CREATE INDEX ws_chat_project_id ON ws_chat (project_id, id);
CREATE INDEX ws_chat_expires ON ws_chat (expires_at) WHERE expires_at IS NOT NULL;
