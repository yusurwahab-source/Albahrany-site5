-- Workspace V2 (Phase 1): how far each person has read each project chat, for unread counts on
-- Home, Conversations and the navigation badge. Holds no message content. Unread = live messages
-- with id > last_read_id that someone else sent (never the shared rev cursor, which also moves when
-- a message is starred). Deleted with the project (workspace.js deleteFolder), so a project that
-- later gets the same id starts with no markers.
CREATE TABLE ws_chat_reads (
  project_id    INTEGER NOT NULL,
  email         TEXT NOT NULL,
  last_read_id  INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (project_id, email)
);
