-- Channels stream (T-015, delivery part of T-010, T-017). Additive only.

-- One row per Telegram message: de-duplication, ordering and retry of inbound processing.
-- The key is (chat, message): Telegram may restart update_id at random after a quiet week.
CREATE TABLE telegram_inbox (
  chat_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  update_id INTEGER,
  sender_id TEXT,                 -- Telegram numeric id
  user_id TEXT REFERENCES users(id),
  media_group_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('received','processing','done','failed','dropped','ignored')),
  reason TEXT,
  payload TEXT,                   -- the message, kept only until it is processed
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_until TEXT,
  sent_at TEXT,
  received_at TEXT NOT NULL,
  finished_at TEXT,
  PRIMARY KEY (chat_id, message_id)
);
CREATE INDEX telegram_inbox_status ON telegram_inbox(status, chat_id, message_id);
CREATE INDEX telegram_inbox_sender ON telegram_inbox(sender_id, received_at);

-- Groups the bot was seen in. Nothing is answered in a group until an administrator connects it.
CREATE TABLE telegram_groups (
  chat_id TEXT PRIMARY KEY,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','connected','disconnected')),
  decided_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL
);

-- A Telegram file is stored in R2 once per person, however many times they send it.
CREATE TABLE telegram_files (
  user_id TEXT NOT NULL REFERENCES users(id),
  file_unique_id TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  mime TEXT,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, file_unique_id)
);

-- Everything that leaves through a channel, with its delivery status.
CREATE TABLE channel_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT NOT NULL UNIQUE,
  chat_id TEXT NOT NULL,
  user_id TEXT REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('text','file')),
  text TEXT,
  file TEXT,                      -- JSON {versionId, name}
  reply_to INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_until TEXT,
  external_message_id INTEGER,
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX channel_outbox_status ON channel_outbox(status, chat_id, id);

-- What a person should be told. The workspace lists these; Telegram gets a copy.
CREATE TABLE notices (
  id TEXT PRIMARY KEY,
  source_key TEXT NOT NULL UNIQUE, -- event id, or brief:<slot>:<user>:<date>
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  task_id TEXT,
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX notices_user ON notices(user_id, read_at, created_at);
CREATE INDEX events_type_at ON events(type, at);

INSERT INTO permissions (role, action, scope) VALUES
 ('owner','message.send','all'),('partner','message.send','shared'),('staff','message.send','shared'),
 ('owner','notice.read','shared'),('partner','notice.read','shared'),('staff','notice.read','shared');
