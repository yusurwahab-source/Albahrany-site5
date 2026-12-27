-- Studies (T-023): a sourced report, comparisons, a financial model and slides made from one record.
INSERT INTO skills (name, class, status, description, license, environment, current_version, updated_at) VALUES
  ('study', 'custom', 'experimental', 'A full feasibility or market study on the open web: sourced report, competitor and supplier comparison, financial model in Excel and a presentation that agree with each other. Name xlsx and pptx with it. Needs the internet.', 'internal', 'heavy', 1, '2026-12-27T00:00:00Z');
INSERT INTO skill_versions (skill, version, body, created_at) VALUES
  ('study', 1, 'For a full study use the study skill. Set it up first: mkdir -p /tmp/skills && tar -xzf {package} -C /tmp/skills && sh /tmp/skills/study/setup.sh. Then read /tmp/skills/study/SKILL.md in full and follow it, including its check and verify steps.', '2026-12-27T00:00:00Z'),
  ('research', 2, 'For research on the web use the research skill. Set it up first: mkdir -p /tmp/skills && tar -xzf {package} -C /tmp/skills && sh /tmp/skills/research/setup.sh. Then read /tmp/skills/research/SKILL.md in full and follow it, including its check of the record.', '2026-12-27T00:00:00Z');
UPDATE skills SET current_version = 2, updated_at = '2026-12-27T00:00:00Z' WHERE name = 'research';

-- A job that looks over the result of another one.
ALTER TABLE exec_jobs ADD COLUMN review_of TEXT REFERENCES exec_jobs(id);
