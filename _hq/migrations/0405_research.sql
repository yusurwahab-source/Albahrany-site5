-- Research (T-022): the record a research job hands in, and the result of checking its quotations.
CREATE TABLE research_reports (
  job_id TEXT PRIMARY KEY REFERENCES exec_jobs(id),    -- its visibility is the job's
  question TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('checking','checked','unchecked','invalid')),
  data TEXT NOT NULL,                                  -- the record (JSON), with our check beside each source and quotation
  problems TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE INDEX research_reports_state ON research_reports (state, updated_at);

INSERT INTO skills (name, class, status, description, license, environment, current_version, updated_at) VALUES
  ('research', 'custom', 'experimental', 'Research a question on the open web: facts with source, date and quotation, kept apart from inferences and assumptions, with a Word report. Needs the internet.', 'internal', 'heavy', 1, '2026-12-27T00:00:00Z');
INSERT INTO skill_versions (skill, version, body, created_at) VALUES
  ('research', 1, 'For research on the web use the research skill. Set it up first: mkdir -p /tmp/skills && tar -xzf {package} -C /tmp/skills && sh /tmp/skills/research/setup.sh. Then read /tmp/skills/research/SKILL.md in full and follow it, including its check of the record.', '2026-12-27T00:00:00Z');
