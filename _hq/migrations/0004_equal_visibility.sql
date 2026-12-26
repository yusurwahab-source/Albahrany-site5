-- Owner decision D-038 (2026-12-26): the three users see the same company information.
-- Personal (private) records stay with their owner. Approving memory, settings, budgets and
-- switching roles remain with the owner; that was not part of the question.
UPDATE permissions SET scope = 'all' WHERE role IN ('partner','staff')
  AND action IN ('memory.read','memory.write','document.read','document.write','task.read','task.write','settings.read','roles.read');
INSERT OR IGNORE INTO permissions (role, action, scope) VALUES
 ('staff','document.write','all'),
 ('partner','events.read','all'), ('staff','events.read','all'),
 ('partner','costs.read','all'), ('staff','costs.read','all');
