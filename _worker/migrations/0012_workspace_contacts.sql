CREATE TABLE ws_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  projects TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(projects))
);
CREATE TRIGGER ws_contact_unlink AFTER DELETE ON ws_folders WHEN OLD.parent_id IS NULL
BEGIN
  UPDATE ws_contacts SET projects=(SELECT json_group_array(value) FROM json_each(projects) WHERE value<>OLD.id)
  WHERE EXISTS (SELECT 1 FROM json_each(projects) WHERE value=OLD.id);
END;
