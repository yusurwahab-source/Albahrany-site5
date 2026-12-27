-- After the security review (T-036): research limits the quotations of one fact; the study's workbook names its question.
INSERT INTO skill_versions (skill, version, body, created_at)
  SELECT skill, version + 1, body, '2026-12-27T00:00:00Z' FROM skill_versions WHERE (skill = 'research' AND version = 2) OR (skill = 'study' AND version = 1);
UPDATE skills SET current_version = current_version + 1, updated_at = '2026-12-27T00:00:00Z' WHERE name IN ('research', 'study');
