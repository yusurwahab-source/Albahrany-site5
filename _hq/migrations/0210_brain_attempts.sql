-- Stream B (brain). Additive only.
-- One row per attempt of a request: a model call, a tool call, or the reading of a file. It says what happened and
-- how it failed, never what was said: opaque ids, counts and codes only. No question, reply, file name, figure,
-- address or reason text is stored here.
CREATE TABLE brain_attempts (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  request_id TEXT NOT NULL,          -- the message that was being answered
  seq INTEGER NOT NULL,              -- order inside the request
  release TEXT,                      -- the deployed version of the Worker
  step TEXT NOT NULL CHECK (step IN ('model','tool','read','check','deliver')),
  rule TEXT,                         -- the rule that chose the plan
  level TEXT,
  model TEXT,                        -- the model that really answered
  role TEXT,
  tool TEXT,
  read_state TEXT,                   -- text, ocr, vision, partial, unread
  passages INTEGER,                  -- passages returned
  matches INTEGER,                   -- distinct documents or records returned
  ms INTEGER,
  usd REAL,
  stop_reason TEXT,
  code TEXT                          -- why it failed, null when it did not
);
CREATE INDEX brain_attempts_request ON brain_attempts(request_id, seq);
CREATE INDEX brain_attempts_code ON brain_attempts(code, at);
