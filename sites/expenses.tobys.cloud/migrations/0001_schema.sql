-- House ledger. The date is when the expense was logged, not necessarily when it was paid.
-- amount_cents is euros. settled is the Uitgaven "overdracht" flag.

CREATE TABLE people (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  spent_on TEXT NOT NULL,
  name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  person_id INTEGER NOT NULL REFERENCES people(id),
  settled INTEGER NOT NULL CHECK (settled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX expenses_spent_on ON expenses (spent_on);
CREATE INDEX expenses_category ON expenses (category_id);
CREATE INDEX expenses_person ON expenses (person_id);
