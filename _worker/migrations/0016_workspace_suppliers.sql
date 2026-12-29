-- Supplier register («الموردون»): one profile per supplier for the whole company, and a log of what
-- was exchanged with it (price request sent, offer received, follow-up, reply), each entry tied to a
-- project when it belongs to one. Entries are written by people; nothing is read from mail or files.
CREATE TABLE ws_suppliers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  supplies    TEXT NOT NULL DEFAULT '',
  tags        TEXT NOT NULL DEFAULT '',
  country     TEXT NOT NULL DEFAULT '',
  city        TEXT NOT NULL DEFAULT '',
  person      TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  email       TEXT NOT NULL DEFAULT '',
  website     TEXT NOT NULL DEFAULT '',
  mark        TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT NOT NULL
);
CREATE TABLE ws_supplier_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id INTEGER NOT NULL REFERENCES ws_suppliers(id) ON DELETE CASCADE,
  project_id  INTEGER REFERENCES ws_folders(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL,
  subject     TEXT NOT NULL,
  on_date     TEXT NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL
);
CREATE INDEX ws_supplier_log_supplier ON ws_supplier_log(supplier_id, on_date);
CREATE INDEX ws_supplier_log_project ON ws_supplier_log(project_id);
