import {
  LedgerError,
  type ExpenseFilter,
  type ExpenseInput,
  type ExpenseRow,
  type Ledger,
  type ExpenseSort,
  type ListFilter,
  type Named,
  type SummaryBy,
  type SummaryRow,
} from "./ledger";

type SummaryRecord = { key: unknown; count: unknown; amount_cents: unknown };

/** D1 returns the SQL alias `amount_cents`, not the ledger field `amountCents`. */
export function toSummaryRow(row: SummaryRecord): SummaryRow {
  const count = Number(row.count);
  const amount = Number(row.amount_cents);
  return {
    key: String(row.key ?? ""),
    count: Number.isFinite(count) ? count : 0,
    amountCents: Number.isFinite(amount) ? amount : 0,
  };
}

type ExpenseRecord = {
  id: number;
  spent_on: string;
  name: string;
  amount_cents: number;
  category: string;
  person: string;
  settled: number;
};

function rowOf(record: ExpenseRecord): ExpenseRow {
  return {
    id: record.id,
    spentOn: record.spent_on,
    name: record.name,
    amountCents: record.amount_cents,
    category: record.category,
    person: record.person,
    settled: record.settled === 1,
  };
}

const EXPENSE_SELECT = `
  SELECT e.id, e.spent_on, e.name, e.amount_cents, e.settled,
         c.name AS category, p.name AS person
  FROM expenses e
  JOIN categories c ON c.id = e.category_id
  JOIN people p ON p.id = e.person_id
`;

function orderBy(sort: ExpenseSort | undefined): string {
  if (!sort) {
    return "e.spent_on DESC, e.id DESC";
  }
  const dir = sort.direction === "asc" ? "ASC" : "DESC";
  switch (sort.column) {
    case "date":
      return `e.spent_on ${dir}, e.id ${dir}`;
    case "name":
      return `e.name COLLATE NOCASE ${dir}, e.id ${dir}`;
    case "category":
      return `c.name COLLATE NOCASE ${dir}, e.id ${dir}`;
    case "person":
      return `p.name COLLATE NOCASE ${dir}, e.id ${dir}`;
    case "settled":
      return `e.settled ${dir}, e.id ${dir}`;
    case "amount":
      return `e.amount_cents ${dir}, e.id ${dir}`;
  }
}

function where(filter: ExpenseFilter): { sql: string; binds: (string | null)[] } {
  return {
    sql: `
      (?1 IS NULL OR e.spent_on >= ?1)
      AND (?2 IS NULL OR e.spent_on <= ?2)
      AND (?3 IS NULL OR c.name = ?3 COLLATE NOCASE)
      AND (?4 IS NULL OR p.name = ?4 COLLATE NOCASE)
    `,
    binds: [filter.from ?? null, filter.to ?? null, filter.category ?? null, filter.person ?? null],
  };
}

export function d1Ledger(db: D1Database): Ledger {
  async function findNamed(table: "people" | "categories", name: string): Promise<Named | null> {
    return db
      .prepare(`SELECT id, name FROM ${table} WHERE name = ?1 COLLATE NOCASE`)
      .bind(name)
      .first<Named>();
  }

  async function resolveIds(input: ExpenseInput): Promise<{ categoryId: number; personId: number; input: ExpenseInput }> {
    const category = await findNamed("categories", input.category);
    if (!category) {
      throw new LedgerError("missing_category", `Unknown category "${input.category}".`);
    }
    const person = await findNamed("people", input.person);
    if (!person) {
      throw new LedgerError("missing_person", `Unknown person "${input.person}".`);
    }
    return {
      categoryId: category.id,
      personId: person.id,
      input: { ...input, category: category.name, person: person.name },
    };
  }

  async function insertExpense(input: ExpenseInput): Promise<number> {
    const resolved = await resolveIds(input);
    const result = await db
      .prepare(
        `INSERT INTO expenses (spent_on, name, amount_cents, category_id, person_id, settled)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      )
      .bind(
        resolved.input.spentOn,
        resolved.input.name,
        resolved.input.amountCents,
        resolved.categoryId,
        resolved.personId,
        resolved.input.settled ? 1 : 0,
      )
      .run();
    return result.meta.last_row_id;
  }

  return {
    async listPeople() {
      const listed = await db.prepare("SELECT id, name FROM people ORDER BY name COLLATE NOCASE").all<Named>();
      return listed.results;
    },
    async listCategories() {
      const listed = await db
        .prepare("SELECT id, name FROM categories ORDER BY name COLLATE NOCASE")
        .all<Named>();
      return listed.results;
    },
    async addPerson(name) {
      if (await findNamed("people", name)) {
        throw new LedgerError("duplicate", "Person already exists.");
      }
      await db.prepare("INSERT INTO people (name) VALUES (?1)").bind(name).run();
      const created = await findNamed("people", name);
      if (!created) {
        throw new LedgerError("not_found", "Person was not saved.");
      }
      return created;
    },
    async addCategory(name) {
      if (await findNamed("categories", name)) {
        throw new LedgerError("duplicate", "Category already exists.");
      }
      await db.prepare("INSERT INTO categories (name) VALUES (?1)").bind(name).run();
      const created = await findNamed("categories", name);
      if (!created) {
        throw new LedgerError("not_found", "Category was not saved.");
      }
      return created;
    },
    async addExpense(input) {
      const id = await insertExpense(input);
      const saved = await this.getExpense(id);
      if (!saved) {
        throw new LedgerError("not_found", "Expense was not saved.");
      }
      return saved;
    },
    async updateExpense(id, input) {
      const existing = await this.getExpense(id);
      if (!existing) {
        throw new LedgerError("not_found", "Expense not found.");
      }
      const resolved = await resolveIds(input);
      await db
        .prepare(
          `UPDATE expenses
           SET spent_on = ?1, name = ?2, amount_cents = ?3, category_id = ?4, person_id = ?5, settled = ?6
           WHERE id = ?7`,
        )
        .bind(
          resolved.input.spentOn,
          resolved.input.name,
          resolved.input.amountCents,
          resolved.categoryId,
          resolved.personId,
          resolved.input.settled ? 1 : 0,
          id,
        )
        .run();
      const saved = await this.getExpense(id);
      if (!saved) {
        throw new LedgerError("not_found", "Expense not found.");
      }
      return saved;
    },
    async deleteExpense(id) {
      const result = await db.prepare("DELETE FROM expenses WHERE id = ?1").bind(id).run();
      if ((result.meta.changes ?? 0) === 0) {
        throw new LedgerError("not_found", "Expense not found.");
      }
    },
    async getExpense(id) {
      const record = await db
        .prepare(`${EXPENSE_SELECT} WHERE e.id = ?1`)
        .bind(id)
        .first<ExpenseRecord>();
      return record ? rowOf(record) : null;
    },
    async listExpenses(filter: ListFilter) {
      const clause = where(filter);
      const listed = await db
        .prepare(
          `${EXPENSE_SELECT}
           WHERE ${clause.sql}
           ORDER BY ${orderBy(filter.sort)}
           LIMIT ?5 OFFSET ?6`,
        )
        .bind(...clause.binds, filter.limit, filter.offset)
        .all<ExpenseRecord>();
      return listed.results.map(rowOf);
    },
    async summarize(by: SummaryBy, filter: ExpenseFilter) {
      const key =
        by === "year" ? "substr(e.spent_on, 1, 4)" : by === "category" ? "c.name" : "p.name";
      const order = by === "category" ? "amount_cents DESC, key" : "key";
      const clause = where(filter);
      const listed = await db
        .prepare(
          `SELECT ${key} AS key, COUNT(*) AS count, SUM(e.amount_cents) AS amount_cents
           FROM expenses e
           JOIN categories c ON c.id = e.category_id
           JOIN people p ON p.id = e.person_id
           WHERE ${clause.sql}
           GROUP BY key
           ORDER BY ${order}`,
        )
        .bind(...clause.binds)
        .all<SummaryRecord>();
      return listed.results.map(toSummaryRow);
    },
  };
}
