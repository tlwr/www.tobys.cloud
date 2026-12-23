-- Tags are a controlled vocabulary. Names are lowercase kebab-case.
-- An expense may have zero or many tags. Categories stay required.

CREATE TABLE tags (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (
    length(name) BETWEEN 1 AND 80
    AND name NOT GLOB '*[^a-z0-9-]*'
    AND name NOT GLOB '-*'
    AND name NOT GLOB '*-'
    AND name NOT GLOB '*--*'
  )
);

CREATE TABLE expense_tags (
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id),
  PRIMARY KEY (expense_id, tag_id)
);

CREATE INDEX expense_tags_tag ON expense_tags (tag_id);
