-- Transcripts of voice messages marked important (★), for the workspace assistant only.
-- Ordinary voice messages are never transcribed. A transcript is made once (Workers AI Whisper) and
-- reused; it is deleted when its message is un-marked (workspace-chat.js) and, through the foreign
-- key, when the message itself is deleted (expiry, project deletion). Needs 0005 (voice messages).
CREATE TABLE ws_voice_transcripts (
  message_id INTEGER PRIMARY KEY REFERENCES ws_chat(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('done', 'failed')),
  text TEXT,                       -- the transcript (status done)
  language TEXT,                   -- detected language, e.g. ar, en
  language_prob REAL,
  uncertain INTEGER NOT NULL DEFAULT 0, -- 1 = the recognition looks unreliable; reports say so
  audio_ms INTEGER,
  model TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,                      -- last error code (status failed)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ws_voice_transcripts_project ON ws_voice_transcripts (project_id);
