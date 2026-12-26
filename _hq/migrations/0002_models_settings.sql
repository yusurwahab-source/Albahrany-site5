-- Model independence, settings and budgets (D-029..D-032). Providers and models are data:
-- adding, disabling or re-pricing one is a row change, never a code change.

CREATE TABLE providers (
  name TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  -- which company data may be sent: all, shared_only (nothing restricted or private), none
  data_policy TEXT NOT NULL DEFAULT 'none' CHECK (data_policy IN ('all','shared_only','none')),
  note TEXT
);
CREATE TABLE models (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL REFERENCES providers(name),
  tier TEXT NOT NULL CHECK (tier IN ('economy','balanced','strong')),
  input_usd_mtok REAL NOT NULL,
  output_usd_mtok REAL NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
-- Settings resolve most specific first: task, then project, then system.
CREATE TABLE settings (
  key TEXT NOT NULL,
  scope_kind TEXT NOT NULL DEFAULT 'system' CHECK (scope_kind IN ('system','project','task')),
  scope_id TEXT NOT NULL DEFAULT '',
  value TEXT NOT NULL,            -- JSON
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (key, scope_kind, scope_id)
);
ALTER TABLE costs ADD COLUMN project_id TEXT;

INSERT INTO providers (name, enabled, data_policy, note) VALUES
 ('anthropic', 1, 'all', 'First provider. Needs the ANTHROPIC_API_KEY secret.'),
 ('workers_ai', 0, 'shared_only', 'Cloudflare Workers AI. Not enabled yet.');
-- Prices: Anthropic price list, USD per million tokens (checked 2026-12-10).
INSERT INTO models (id, provider, tier, input_usd_mtok, output_usd_mtok) VALUES
 ('claude-haiku-5-5', 'anthropic', 'economy', 0.10, 0.50),
 ('claude-sonnet-5-6', 'anthropic', 'balanced', 2.00, 10.00),
 ('claude-opus-5-6', 'anthropic', 'strong', 4.00, 20.00);

-- Defaults. The monthly budget starts at 0: no paid model call happens until the owner sets one.
INSERT INTO settings (key, value, updated_at) VALUES
 ('quality.mode', '"balanced"', '2026-12-26T00:00:00Z'),          -- economy | balanced | maximum
 ('model.auto', 'true', '2026-12-26T00:00:00Z'),
 ('budget.monthly_usd', '0', '2026-12-26T00:00:00Z'),
 ('budget.task_usd', '2', '2026-12-26T00:00:00Z'),
 ('budget.alert_ratio', '0.8', '2026-12-26T00:00:00Z'),
 ('limit.max_tool_calls', '40', '2026-12-26T00:00:00Z'),
 ('limit.max_retries', '2', '2026-12-26T00:00:00Z'),
 ('limit.max_concurrent_agents', '3', '2026-12-26T00:00:00Z'),
 ('limit.max_minutes', '30', '2026-12-26T00:00:00Z'),
 ('feature.internet_research', 'true', '2026-12-26T00:00:00Z'),
 ('feature.deep_research', 'false', '2026-12-26T00:00:00Z'),      -- only when asked for
 ('feature.heavy_tasks', 'true', '2026-12-26T00:00:00Z'),
 ('feature.automations', 'true', '2026-12-26T00:00:00Z'),
 ('feature.auto_followups', 'true', '2026-12-26T00:00:00Z'),
 ('feature.notifications', 'true', '2026-12-26T00:00:00Z'),
 ('work.background_paused', 'false', '2026-12-26T00:00:00Z'),
 ('work.default_level', '"register_only"', '2026-12-26T00:00:00Z');

INSERT INTO permissions (role, action, scope) VALUES ('owner','settings.write','all'), ('owner','settings.read','all'),
 ('partner','settings.read','shared'), ('staff','settings.read','shared');
