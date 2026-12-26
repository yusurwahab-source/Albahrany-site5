-- Company documents (T-039): letterhead kept apart from content, computed totals, "change the price only".
-- The company identity itself (logos) is not in the repository; it comes with each job as files.
INSERT INTO skills (name, class, status, description, license, environment, current_version, updated_at) VALUES
  ('company_docs', 'custom', 'experimental', 'Al Bahrany offers, contracts, annexes and reports in Word with the company letterhead or a neutral layout, computed totals, and "change the price only". In Arabic or English.', 'internal', 'heavy', 1, '2026-12-27T00:00:00Z');
INSERT INTO skill_versions (skill, version, body, created_at) VALUES
  ('company_docs', 1, 'For an offer, contract, annex or report of the company use the company_docs skill. Set it up first: mkdir -p /tmp/skills && tar -xzf {package} -C /tmp/skills && sh /tmp/skills/company_docs/setup.sh. Then read /tmp/skills/company_docs/SKILL.md in full and follow it, including its checks of the finished file.', '2026-12-27T00:00:00Z');
