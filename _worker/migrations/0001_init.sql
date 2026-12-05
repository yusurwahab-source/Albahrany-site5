-- Albahrany Group website — first schema (Cloudflare D1 / SQLite).
-- Dates are ISO-8601 UTC text ("2026-12-05T10:15:00.000Z").

-- ---------------------------------------------------------------- requests
CREATE TABLE counters (
  name  TEXT PRIMARY KEY,           -- e.g. "request-2026"
  value INTEGER NOT NULL
);

CREATE TABLE requests (
  id          INTEGER PRIMARY KEY,
  ref         TEXT NOT NULL UNIQUE, -- AB-2026-0001
  idem        TEXT UNIQUE,          -- the browser's idempotency key: a retried send returns the same ref
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('study','project','quote','consultation','inquiry')),
  services    TEXT NOT NULL DEFAULT '[]',   -- JSON array of service keys
  name        TEXT NOT NULL,
  phone       TEXT NOT NULL,
  email       TEXT NOT NULL DEFAULT '',
  location    TEXT NOT NULL DEFAULT '',
  title       TEXT NOT NULL DEFAULT '',
  details     TEXT NOT NULL,
  lang        TEXT NOT NULL DEFAULT 'ar',
  page        TEXT NOT NULL DEFAULT '',     -- the page the form was sent from
  source      TEXT NOT NULL DEFAULT '',     -- "dialog" or "contact"
  status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','review','progress','done','archived')),
  read_at     TEXT,                         -- NULL = unread
  file_count  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX requests_created ON requests (created_at DESC);
CREATE INDEX requests_status ON requests (status, created_at DESC);

CREATE TABLE request_files (
  id          INTEGER PRIMARY KEY,
  request_id  INTEGER NOT NULL REFERENCES requests (id),
  r2_key      TEXT NOT NULL UNIQUE,         -- in the private bucket only; never a public URL
  name        TEXT NOT NULL,
  type        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX request_files_req ON request_files (request_id);

CREATE TABLE request_notes (
  id          INTEGER PRIMARY KEY,
  request_id  INTEGER NOT NULL REFERENCES requests (id),
  author      TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX request_notes_req ON request_notes (request_id);

-- who changed what (status changes, notes, downloads)
CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY,
  at          TEXT NOT NULL,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  target      TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX audit_log_at ON audit_log (at DESC);

-- fixed-window counters for rate limits (key holds the window)
CREATE TABLE rate_limits (
  key         TEXT PRIMARY KEY,
  count       INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL              -- unix seconds
);

-- ---------------------------------------------------------------- blog
CREATE TABLE categories (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name_ar     TEXT NOT NULL,
  name_en     TEXT NOT NULL DEFAULT '',
  name_ku     TEXT NOT NULL DEFAULT '',
  sort        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE posts (
  id          INTEGER PRIMARY KEY,
  category_id INTEGER REFERENCES categories (id),
  services    TEXT NOT NULL DEFAULT '[]',   -- JSON array of service keys (related articles on service pages)
  cover_key   TEXT,                         -- key in the public media bucket
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  review_notes TEXT NOT NULL DEFAULT ''     -- internal only, never published
);

-- one row per language of a post; each language is published on its own
CREATE TABLE post_translations (
  id              INTEGER PRIMARY KEY,
  post_id         INTEGER NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  lang            TEXT NOT NULL CHECK (lang IN ('ar','en','ku')),
  slug            TEXT NOT NULL,
  title           TEXT NOT NULL,
  excerpt         TEXT NOT NULL DEFAULT '',
  body_html       TEXT NOT NULL DEFAULT '', -- sanitized on save
  seo_title       TEXT NOT NULL DEFAULT '',
  seo_description TEXT NOT NULL DEFAULT '',
  cover_alt       TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  published_at    TEXT,                     -- in the future = scheduled
  updated_at      TEXT NOT NULL,
  UNIQUE (post_id, lang),
  UNIQUE (lang, slug)
);
CREATE INDEX post_tr_live ON post_translations (lang, status, published_at DESC);

CREATE TABLE media (
  id          INTEGER PRIMARY KEY,
  r2_key      TEXT NOT NULL UNIQUE,         -- served at /media/<r2_key>
  name        TEXT NOT NULL,
  type        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  width       INTEGER,
  height      INTEGER,
  alt_ar      TEXT NOT NULL DEFAULT '',
  alt_en      TEXT NOT NULL DEFAULT '',
  alt_ku      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);

-- categories that match the site's services (names follow the pages)
INSERT INTO categories (slug, name_ar, name_en, name_ku, sort) VALUES
  ('central-cooling', 'التبريد والتكييف المركزي', 'Central cooling & HVAC', 'فێنککردنەوە و ئێرکۆندیشنی ناوەندی', 1),
  ('refrigeration', 'التبريد الصناعي والتجاري', 'Industrial & commercial refrigeration', 'فێنککردنەوەی پیشەسازی و بازرگانی', 2),
  ('fire-protection', 'مكافحة الحرائق', 'Fire protection', 'بەرگری لە ئاگر', 3),
  ('building-management', 'إدارة البنايات (BMS)', 'Building management (BMS)', 'بەڕێوەبردنی باڵەخانە (BMS)', 4),
  ('elevators', 'المصاعد والسلالم الكهربائية', 'Elevators & escalators', 'ئاسانسۆر و پلیکانەی کارەبایی', 5);
