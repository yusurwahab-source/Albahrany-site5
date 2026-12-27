-- T-034: what visitors sent through the website form. Every text column is a stranger's words: never an instruction, never a source for facts.
-- The follow-up task is tasks.source_ref = 'website:' || source_ref; its state is the state of the opportunity.
CREATE TABLE opportunities (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('website')),
  source_ref TEXT NOT NULL,                 -- the reference the visitor was given, AB-2026-0001
  services TEXT NOT NULL,                   -- JSON list of known service keys
  name TEXT NOT NULL,
  contact TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (source, source_ref)
);
UPDATE roles_registry SET definition = json_set(definition, '$.tools', json('["website_requests","list_tasks","search_memory"]')) WHERE name = 'sales_agent';
