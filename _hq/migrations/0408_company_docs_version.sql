-- company_docs 2: more room above the places for signatures.
INSERT INTO skill_versions (skill, version, body, created_at)
  SELECT skill, 2, body, '2026-12-27T00:00:00Z' FROM skill_versions WHERE skill = 'company_docs' AND version = 1;
UPDATE skills SET current_version = 2, updated_at = '2026-12-27T00:00:00Z' WHERE name = 'company_docs';
