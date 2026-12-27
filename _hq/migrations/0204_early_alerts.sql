-- T-030: what a person was already told by the early alerts, so that nothing is repeated every day.
CREATE TABLE alerts_told (
  user_id TEXT NOT NULL REFERENCES users(id),
  key TEXT NOT NULL,                        -- the finding, e.g. quote:<version>
  times INTEGER NOT NULL DEFAULT 1,
  told_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('feature.early_alerts', 'false', '2026-12-27T00:00:00Z');   -- off until the owner switches it on
