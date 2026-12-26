-- ALBAHRANY AI HQ data model v1. Times are ISO-8601 UTC text. Ids are text (prefix + random).
-- Rule: nothing is deleted; records are superseded or closed, and every change leaves an event.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE,              -- Cloudflare Access identity (workspace)
  telegram_id TEXT UNIQUE,        -- Telegram numeric id (bridge)
  role TEXT NOT NULL CHECK (role IN ('owner','partner','staff')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- What a role may do. action = verb.object, scope = which visibility levels it covers.
CREATE TABLE permissions (
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'shared' CHECK (scope IN ('shared','restricted','all')),
  PRIMARY KEY (role, action)
);

-- Things the company knows about: project, client, supplier, brand, person, company, equipment.
CREATE TABLE entities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  status TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (kind, name)
);
CREATE TABLE relations (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL REFERENCES entities(id),
  to_id TEXT NOT NULL REFERENCES entities(id),
  kind TEXT NOT NULL,             -- client_of, supplier_of, brand_in, part_of ...
  source_ref TEXT,
  confidence TEXT NOT NULL DEFAULT 'unverified',
  created_at TEXT NOT NULL
);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'unknown',   -- supplier_offer, our_quotation, draft_contract, signed_contract, boq, spec, drawing, report, other, unknown
  kind_confidence TEXT NOT NULL DEFAULT 'unverified',
  project_id TEXT REFERENCES entities(id),
  visibility TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('shared','restricted','private')),
  owner_id TEXT REFERENCES users(id),
  current_version_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE document_versions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id),
  r2_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  source_path TEXT,               -- where the file came from (folder path, upload, telegram)
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  mime TEXT,
  doc_date TEXT,                  -- date written in or on the document, when found
  version_label TEXT,
  text_status TEXT NOT NULL DEFAULT 'pending',  -- pending, extracted, needs_ocr, unsupported, failed
  pages INTEGER,
  added_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX document_versions_sha ON document_versions(document_id, sha256);
CREATE INDEX document_versions_hash ON document_versions(sha256);
CREATE TABLE document_chunks (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES document_versions(id),
  seq INTEGER NOT NULL,
  page INTEGER,
  text TEXT NOT NULL
);
CREATE VIRTUAL TABLE document_chunks_fts USING fts5(text, content='document_chunks', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER document_chunks_ai AFTER INSERT ON document_chunks BEGIN
  INSERT INTO document_chunks_fts(rowid, text) VALUES (new.rowid, new.text);
END;

-- Company memory. One row per statement; a correction adds a new row and marks the old one superseded.
CREATE TABLE memory_records (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('fact','decision','opinion','assumption','suggestion','procedure','lesson','note','preference')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','superseded','rejected')),
  confidence TEXT NOT NULL DEFAULT 'unverified' CHECK (confidence IN ('verified','owner_stated','from_document','inferred','unverified')),
  visibility TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('shared','restricted','private')),
  owner_id TEXT REFERENCES users(id),       -- for private records: whose
  entity_id TEXT REFERENCES entities(id),
  source_kind TEXT NOT NULL,                -- user_message, document, web, system
  source_ref TEXT,                          -- message id, document version id, url
  author_id TEXT REFERENCES users(id),
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT,
  supersedes TEXT REFERENCES memory_records(id),
  superseded_by TEXT REFERENCES memory_records(id),
  valid_from TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX memory_status ON memory_records(status, type);
CREATE VIRTUAL TABLE memory_fts USING fts5(title, body, content='memory_records', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER memory_ai AFTER INSERT ON memory_records BEGIN
  INSERT INTO memory_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  details TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting','done','cancelled')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  assignee_id TEXT REFERENCES users(id),
  requester_id TEXT REFERENCES users(id),
  project_id TEXT REFERENCES entities(id),
  due_at TEXT,
  follow_up_at TEXT,              -- when to check for an update
  escalated_at TEXT,              -- when the requester was told there was no update
  last_update_at TEXT,
  source_ref TEXT,
  visibility TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('shared','restricted','private')),
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX tasks_open ON tasks(status, follow_up_at);
CREATE TABLE task_updates (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  author_id TEXT REFERENCES users(id),
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE reminders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  due_at TEXT NOT NULL,
  task_id TEXT REFERENCES tasks(id),
  sent_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX reminders_due ON reminders(sent_at, due_at);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  subject_kind TEXT NOT NULL,     -- memory_record, document, quotation, skill_change ...
  subject_id TEXT NOT NULL,
  requested_by TEXT,              -- user id or role name of a digital employee
  approver_id TEXT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  note TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,          -- workspace, telegram_private, telegram_group, email
  external_id TEXT,
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (channel, external_id)
);
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  sender_id TEXT REFERENCES users(id),
  trust TEXT NOT NULL DEFAULT 'external' CHECK (trust IN ('internal','external')),
  external_message_id TEXT,
  reply_to TEXT,
  text TEXT,
  attachments TEXT NOT NULL DEFAULT '[]',
  delivery_status TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (conversation_id, external_message_id)   -- de-duplication of bridge deliveries
);

-- Append-only activity and audit log. The virtual office and dashboards read this.
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor_kind TEXT NOT NULL,       -- user, role, system
  actor_id TEXT,
  type TEXT NOT NULL,             -- e.g. memory.saved, task.created, access.denied
  subject_kind TEXT,
  subject_id TEXT,
  data TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX events_at ON events(at);
CREATE INDEX events_subject ON events(subject_kind, subject_id);
CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

CREATE TABLE costs (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,             -- model, sandbox, search, browser, transcription
  provider TEXT,
  model TEXT,
  input_tokens INTEGER DEFAULT 0,
  output_tokens INTEGER DEFAULT 0,
  cache_read_tokens INTEGER DEFAULT 0,
  usd REAL NOT NULL DEFAULT 0,
  user_id TEXT,
  task_ref TEXT,
  skill TEXT
);
CREATE INDEX costs_at ON costs(at);

CREATE TABLE skills (
  name TEXT PRIMARY KEY,
  class TEXT NOT NULL,            -- imported, adapted, custom
  status TEXT NOT NULL DEFAULT 'experimental',  -- experimental, approved, retired
  description TEXT NOT NULL,
  source_repo TEXT, source_commit TEXT, license TEXT,
  environment TEXT NOT NULL DEFAULT 'fast',     -- fast (Worker) or heavy (sandbox)
  current_version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE skill_versions (
  skill TEXT NOT NULL REFERENCES skills(name),
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  eval_result TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (skill, version)
);
CREATE TABLE roles_registry (
  name TEXT PRIMARY KEY,
  department TEXT NOT NULL,
  definition TEXT NOT NULL,       -- JSON: responsibilities, skills, tools, permissions, memory scope, metrics, escalation, approvals
  status TEXT NOT NULL DEFAULT 'planned',
  updated_at TEXT NOT NULL
);

CREATE TABLE knowledge_gaps (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  why TEXT,
  ask_user_id TEXT REFERENCES users(id),
  priority INTEGER NOT NULL DEFAULT 3,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','asked','answered','dropped')),
  asked_at TEXT,
  answer TEXT,
  answered_record_id TEXT REFERENCES memory_records(id),
  created_at TEXT NOT NULL
);
CREATE TABLE lessons (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,             -- success, failure, correction, tool_failure, cost
  text TEXT NOT NULL,
  ref TEXT,
  created_at TEXT NOT NULL
);

-- Starting permission matrix (KG-01 will refine it): owner sees everything; partner and staff see shared items.
INSERT INTO permissions (role, action, scope) VALUES
 ('owner','memory.read','all'),('owner','memory.write','all'),('owner','memory.approve','all'),
 ('owner','document.read','all'),('owner','document.write','all'),
 ('owner','task.read','all'),('owner','task.write','all'),
 ('owner','admin.users','all'),('owner','events.read','all'),('owner','costs.read','all'),
 ('partner','memory.read','shared'),('partner','memory.write','shared'),
 ('partner','document.read','shared'),('partner','document.write','shared'),
 ('partner','task.read','shared'),('partner','task.write','shared'),
 ('staff','memory.read','shared'),('staff','memory.write','shared'),
 ('staff','document.read','shared'),
 ('staff','task.read','shared'),('staff','task.write','shared');
