import { TAG_ERROR, parseTag } from "./fields";
import {
  LedgerError,
  normalizeTags,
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
import {
  METADATA_ERROR,
  copyMetadata,
  metadataFromSql,
  metadataJson,
  metadataPath,
  parseMetadata,
  sourceTransaction,
  type LabelClause,
  type Metadata,
} from "./metadata";
import { mergeSeries, type DaySlice, type TagSlice } from "./series";

/** D1 allows 100 bound parameters. Stay under that even with tags and a selector. */
const MAX_BINDS = 90;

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
  person: string;
  settled: number;
  tags: string | null;
  metadata: string | null;
};

/** group_concat of kebab-case names. D1 allows 100 bound parameters, so this is not an IN list of expense ids. */
export function tagsFromGroup(value: unknown): string[] {
  if (typeof value !== "string" || value.length === 0) {
    return [];
  }
  return normalizeTags(value.split(","));
}

function finite(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function rowOf(record: ExpenseRecord): ExpenseRow {
  return {
    id: record.id,
    spentOn: record.spent_on,
    name: record.name,
    amountCents: record.amount_cents,
    person: record.person,
    settled: record.settled === 1,
    tags: tagsFromGroup(record.tags),
    metadata: metadataFromSql(record.metadata),
  };
}

const EXPENSE_SELECT = `
  SELECT e.id, e.spent_on, e.name, e.amount_cents, e.settled, e.metadata,
         p.name AS person,
         (
           SELECT group_concat(t.name, ',')
           FROM expense_tags et
           JOIN tags t ON t.id = et.tag_id
           WHERE et.expense_id = e.id
         ) AS tags
  FROM expenses e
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
    case "person":
      return `p.name COLLATE NOCASE ${dir}, e.id ${dir}`;
    case "settled":
      return `e.settled ${dir}, e.id ${dir}`;
    case "amount":
      return `e.amount_cents ${dir}, e.id ${dir}`;
  }
}

function where(filter: ExpenseFilter): { sql: string; binds: (string | number | null)[] } {
  const binds: (string | number | null)[] = [filter.from ?? null, filter.to ?? null, filter.person ?? null];
  let sql = `
      (?1 IS NULL OR e.spent_on >= ?1)
      AND (?2 IS NULL OR e.spent_on <= ?2)
      AND (?3 IS NULL OR p.name = ?3 COLLATE NOCASE)
    `;
  const tags = normalizeTags(filter.tags);
  if (tags.length > 0) {
    let next = binds.length + 1;
    const placeholders = tags.map(() => {
      const placeholder = `?${next}`;
      next += 1;
      return placeholder;
    });
    const count = `?${next}`;
    sql += `
      AND (
        SELECT COUNT(DISTINCT t.name)
        FROM expense_tags et
        JOIN tags t ON t.id = et.tag_id
        WHERE et.expense_id = e.id AND t.name IN (${placeholders.join(", ")})
      ) = ${count}
    `;
    binds.push(...tags, tags.length);
  }
  const selector = filter.selector ?? [];
  for (const clause of selector) {
    const pathIndex = binds.length + 1;
    binds.push(metadataPath(clause.key));
    sql += selectorSql(clause, pathIndex, binds);
  }
  if (binds.length > MAX_BINDS) {
    throw new LedgerError("invalid_metadata", "Too many filter values.");
  }
  return { sql, binds };
}

function selectorSql(clause: LabelClause, pathIndex: number, binds: (string | number | null)[]): string {
  const extract = `json_extract(e.metadata, ?${pathIndex})`;
  if (clause.op === "exists") {
    return ` AND ${extract} IS NOT NULL`;
  }
  if (clause.op === "missing") {
    return ` AND ${extract} IS NULL`;
  }
  if (clause.op !== "eq" && clause.op !== "neq") {
    return "";
  }
  const valueIndex = binds.length + 1;
  binds.push(clause.value);
  if (clause.op === "eq") {
    return ` AND ${extract} = ?${valueIndex}`;
  }
  return ` AND (${extract} IS NULL OR ${extract} != ?${valueIndex})`;
}

function isUniqueConstraint(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

function requireMetadata(value: Metadata | undefined, fallback: Metadata): Metadata {
  if (value === undefined) {
    return copyMetadata(fallback);
  }
  const parsed = parseMetadata(value);
  if (!parsed) {
    throw new LedgerError("invalid_metadata", METADATA_ERROR);
  }
  return parsed;
}

function summarySql(by: SummaryBy, whereSql: string): string {
  if (by === "tag") {
    return `
      SELECT t.name AS key, COUNT(*) AS count, SUM(e.amount_cents) AS amount_cents
      FROM expenses e
      JOIN people p ON p.id = e.person_id
      JOIN expense_tags et ON et.expense_id = e.id
      JOIN tags t ON t.id = et.tag_id
      WHERE ${whereSql}
      GROUP BY t.name
      ORDER BY amount_cents DESC, key
    `;
  }
  const key = by === "year" ? "substr(e.spent_on, 1, 4)" : "p.name";
  return `
    SELECT ${key} AS key, COUNT(*) AS count, SUM(e.amount_cents) AS amount_cents
    FROM expenses e
    JOIN people p ON p.id = e.person_id
    WHERE ${whereSql}
    GROUP BY key
    ORDER BY key
  `;
}

export function d1Ledger(db: D1Database): Ledger {
  async function findPerson(name: string): Promise<Named | null> {
    return db.prepare("SELECT id, name FROM people WHERE name = ?1 COLLATE NOCASE").bind(name).first<Named>();
  }

  async function findTag(name: string): Promise<Named | null> {
    return db.prepare("SELECT id, name FROM tags WHERE name = ?1").bind(name).first<Named>();
  }

  async function resolveTags(names: readonly string[] | undefined): Promise<{ ids: number[]; names: string[] }> {
    const wanted = normalizeTags(names);
    const ids: number[] = [];
    const resolved: string[] = [];
    for (const name of wanted) {
      const tagName = parseTag(name);
      if (!tagName) {
        throw new LedgerError("invalid_tag", TAG_ERROR);
      }
      const tag = await findTag(tagName);
      if (!tag) {
        throw new LedgerError("missing_tag", `Unknown tag "${tagName}".`);
      }
      ids.push(tag.id);
      resolved.push(tag.name);
    }
    return { ids, names: resolved };
  }

  async function resolveIds(
    input: ExpenseInput,
  ): Promise<{ personId: number; tagIds: number[]; input: ExpenseInput }> {
    const person = await findPerson(input.person);
    if (!person) {
      throw new LedgerError("missing_person", `Unknown person "${input.person}".`);
    }
    const tags = await resolveTags(input.tags);
    return {
      personId: person.id,
      tagIds: tags.ids,
      input: { ...input, person: person.name, tags: tags.names },
    };
  }

  function tagWrites(expenseId: number, tagIds: number[]): D1PreparedStatement[] {
    const statements = [db.prepare("DELETE FROM expense_tags WHERE expense_id = ?1").bind(expenseId)];
    for (const tagId of tagIds) {
      statements.push(
        db.prepare("INSERT INTO expense_tags (expense_id, tag_id) VALUES (?1, ?2)").bind(expenseId, tagId),
      );
    }
    return statements;
  }

  async function findSourceTransaction(metadata: Metadata, exceptId?: number): Promise<number | null> {
    const pair = sourceTransaction(metadata);
    if (!pair) {
      return null;
    }
    const row = await db
      .prepare(
        `SELECT id FROM expenses
         WHERE json_extract(metadata, '$."synci.io/transaction-id"') = ?1
           AND (
             (?2 IS NULL AND json_extract(metadata, '$.source') IS NULL)
             OR json_extract(metadata, '$.source') = ?2
           )
           AND (?3 IS NULL OR id != ?3)
         LIMIT 1`,
      )
      .bind(pair.transactionId, pair.source, exceptId ?? null)
      .first<{ id: number }>();
    return row?.id ?? null;
  }

  async function duplicateError(metadata: Metadata, exceptId?: number): Promise<LedgerError> {
    const existingId = await findSourceTransaction(metadata, exceptId);
    const named = existingId ? ` Expense ${existingId} already has this source transaction.` : "";
    return new LedgerError(
      "duplicate_source_transaction",
      `Duplicate source transaction.${named}`,
      existingId ?? undefined,
    );
  }

  return {
    async listPeople() {
      const listed = await db.prepare("SELECT id, name FROM people ORDER BY name COLLATE NOCASE").all<Named>();
      return listed.results;
    },
    async listTags() {
      const listed = await db.prepare("SELECT id, name FROM tags ORDER BY name").all<Named>();
      return listed.results;
    },
    async addPerson(name) {
      if (await findPerson(name)) {
        throw new LedgerError("duplicate", "Person already exists.");
      }
      await db.prepare("INSERT INTO people (name) VALUES (?1)").bind(name).run();
      const created = await findPerson(name);
      if (!created) {
        throw new LedgerError("not_found", "Person was not saved.");
      }
      return created;
    },
    async addTag(name) {
      const tagName = parseTag(name);
      if (!tagName) {
        throw new LedgerError("invalid_tag", TAG_ERROR);
      }
      if (await findTag(tagName)) {
        throw new LedgerError("duplicate", "Tag already exists.");
      }
      await db.prepare("INSERT INTO tags (name) VALUES (?1)").bind(tagName).run();
      const created = await findTag(tagName);
      if (!created) {
        throw new LedgerError("not_found", "Tag was not saved.");
      }
      return created;
    },
    async addExpense(input) {
      const resolved = await resolveIds(input);
      const metadata = requireMetadata(input.metadata, {});
      try {
        const inserted = await db
          .prepare(
            `INSERT INTO expenses (spent_on, name, amount_cents, person_id, settled, metadata)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
          )
          .bind(
            resolved.input.spentOn,
            resolved.input.name,
            resolved.input.amountCents,
            resolved.personId,
            resolved.input.settled ? 1 : 0,
            metadataJson(metadata),
          )
          .run();
        const id = inserted.meta.last_row_id;
        await db.batch(tagWrites(id, resolved.tagIds));
        const saved = await this.getExpense(id);
        if (!saved) {
          throw new LedgerError("not_found", "Expense was not saved.");
        }
        return saved;
      } catch (error) {
        if (error instanceof LedgerError) {
          throw error;
        }
        if (isUniqueConstraint(error)) {
          throw await duplicateError(metadata);
        }
        throw error;
      }
    },
    async updateExpense(id, input) {
      const existing = await this.getExpense(id);
      if (!existing) {
        throw new LedgerError("not_found", "Expense not found.");
      }
      const resolved = await resolveIds(input);
      const metadata = requireMetadata(input.metadata, existing.metadata);
      try {
        await db.batch([
          db
            .prepare(
              `UPDATE expenses
               SET spent_on = ?1, name = ?2, amount_cents = ?3, person_id = ?4, settled = ?5, metadata = ?6
               WHERE id = ?7`,
            )
            .bind(
              resolved.input.spentOn,
              resolved.input.name,
              resolved.input.amountCents,
              resolved.personId,
              resolved.input.settled ? 1 : 0,
              metadataJson(metadata),
              id,
            ),
          ...tagWrites(id, resolved.tagIds),
        ]);
      } catch (error) {
        if (isUniqueConstraint(error)) {
          throw await duplicateError(metadata, id);
        }
        throw error;
      }
      const saved = await this.getExpense(id);
      if (!saved) {
        throw new LedgerError("not_found", "Expense not found.");
      }
      return saved;
    },
    async deleteExpense(id) {
      const deleted = await db.batch([
        db.prepare("DELETE FROM expense_tags WHERE expense_id = ?1").bind(id),
        db.prepare("DELETE FROM expenses WHERE id = ?1").bind(id),
      ]);
      if ((deleted[1]?.meta.changes ?? 0) === 0) {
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
      const limit = clause.binds.length + 1;
      const offset = clause.binds.length + 2;
      const listed = await db
        .prepare(
          `${EXPENSE_SELECT}
           WHERE ${clause.sql}
           ORDER BY ${orderBy(filter.sort)}
           LIMIT ?${limit} OFFSET ?${offset}`,
        )
        .bind(...clause.binds, filter.limit, filter.offset)
        .all<ExpenseRecord>();
      return listed.results.map(rowOf);
    },
    async series(filter: ExpenseFilter) {
      const clause = where(filter);
      // Outer tag alias is tg. where() already uses t inside its tag subquery.
      const days = db
        .prepare(
          `SELECT e.spent_on AS spent_on,
                  COUNT(*) AS count,
                  SUM(e.amount_cents) AS amount_cents,
                  SUM(CASE WHEN NOT EXISTS (
                    SELECT 1 FROM expense_tags et WHERE et.expense_id = e.id
                  ) THEN 1 ELSE 0 END) AS untagged_count,
                  SUM(CASE WHEN NOT EXISTS (
                    SELECT 1 FROM expense_tags et WHERE et.expense_id = e.id
                  ) THEN e.amount_cents ELSE 0 END) AS untagged_cents
           FROM expenses e
           JOIN people p ON p.id = e.person_id
           WHERE ${clause.sql}
           GROUP BY e.spent_on
           ORDER BY e.spent_on`,
        )
        .bind(...clause.binds)
        .all<{
          spent_on: unknown;
          count: unknown;
          amount_cents: unknown;
          untagged_count: unknown;
          untagged_cents: unknown;
        }>();
      const tags = db
        .prepare(
          `SELECT e.spent_on AS spent_on,
                  tg.name AS tag,
                  COUNT(*) AS count,
                  SUM(e.amount_cents) AS amount_cents
           FROM expenses e
           JOIN people p ON p.id = e.person_id
           JOIN expense_tags et ON et.expense_id = e.id
           JOIN tags tg ON tg.id = et.tag_id
           WHERE ${clause.sql}
           GROUP BY e.spent_on, tg.name
           ORDER BY e.spent_on, amount_cents DESC, tg.name`,
        )
        .bind(...clause.binds)
        .all<{ spent_on: unknown; tag: unknown; count: unknown; amount_cents: unknown }>();
      const [dayRows, tagRows] = await Promise.all([days, tags]);
      const daySlices: DaySlice[] = dayRows.results.map((row) => ({
        date: String(row.spent_on ?? ""),
        count: finite(row.count),
        amountCents: finite(row.amount_cents),
        untaggedCount: finite(row.untagged_count),
        untaggedCents: finite(row.untagged_cents),
      }));
      const tagSlices: TagSlice[] = [];
      for (const row of tagRows.results) {
        const tag = String(row.tag ?? "");
        if (!tag) {
          continue;
        }
        tagSlices.push({
          date: String(row.spent_on ?? ""),
          tag,
          count: finite(row.count),
          amountCents: finite(row.amount_cents),
        });
      }
      return mergeSeries(daySlices, tagSlices);
    },
    async summarize(by: SummaryBy, filter: ExpenseFilter) {
      const clause = where(filter);
      const listed = await db
        .prepare(summarySql(by, clause.sql))
        .bind(...clause.binds)
        .all<SummaryRecord>();
      return listed.results.map(toSummaryRow);
    },
  };
}
