-- A project's summary («ملخص المشروع»): one short text per project with the stage its files show.
-- It is written from outside the site (the company's Claude project, or the administrator); the
-- Worker only stores and shows it, with the date it was written. No AI call in the site.
CREATE TABLE ws_project_briefs (
  project_id  INTEGER PRIMARY KEY REFERENCES ws_folders(id),
  stage       TEXT NOT NULL,
  body        TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT NOT NULL
);
