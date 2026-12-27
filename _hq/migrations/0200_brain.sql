-- Stream B (brain). Additive only.
-- The project a conversation is about, so "this project" means something.
ALTER TABLE conversations ADD COLUMN project_id TEXT;
-- What came with a reply (sources, files, pending, cost, visibility), so history can show it again.
ALTER TABLE messages ADD COLUMN meta TEXT NOT NULL DEFAULT '{}';

-- A question or confirmation waiting for one person's next message in one conversation.
CREATE TABLE brain_pending (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('confirmation','question')),
  title TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  payload TEXT NOT NULL,          -- JSON: what to do for each answer
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','dropped')),
  created_at TEXT NOT NULL
);
CREATE INDEX brain_pending_open ON brain_pending(conversation_id, user_id, status);
