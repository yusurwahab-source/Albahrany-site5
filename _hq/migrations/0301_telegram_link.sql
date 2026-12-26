-- Personal one-time links: a Telegram account is bound to a user only by opening a link made for that user.
CREATE TABLE telegram_links (
  code_hash TEXT PRIMARY KEY,     -- SHA-256 of the code; the code itself is never stored
  user_id TEXT NOT NULL REFERENCES users(id),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
-- What the channel knows about itself: the bot's name, and which webhook is registered.
CREATE TABLE channel_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
