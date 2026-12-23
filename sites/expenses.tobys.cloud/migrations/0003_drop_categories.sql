-- Categories are gone. Expense rows and their tag links stay.
-- SQLite will not DROP COLUMN on category_id: it is indexed and a foreign key.
-- expense_tags cascades when expenses is dropped, so the links are copied first.

ALTER TABLE expense_tags RENAME TO expense_tags_old;
ALTER TABLE expenses RENAME TO expenses_old;

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  spent_on TEXT NOT NULL,
  name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  person_id INTEGER NOT NULL REFERENCES people(id),
  settled INTEGER NOT NULL CHECK (settled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO expenses (id, spent_on, name, amount_cents, person_id, settled, created_at)
SELECT id, spent_on, name, amount_cents, person_id, settled, created_at
FROM expenses_old;

CREATE TABLE expense_tags (
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id),
  PRIMARY KEY (expense_id, tag_id)
);

INSERT INTO expense_tags (expense_id, tag_id)
SELECT expense_id, tag_id FROM expense_tags_old;

DROP TABLE expense_tags_old;
DROP TABLE expenses_old;
DROP TABLE categories;

CREATE INDEX expenses_spent_on ON expenses (spent_on);
CREATE INDEX expenses_person ON expenses (person_id);
CREATE INDEX expense_tags_tag ON expense_tags (tag_id);
