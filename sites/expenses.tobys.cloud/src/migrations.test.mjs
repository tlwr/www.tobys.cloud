import { describe, expect, it } from "vitest";
import { d1Ledger } from "./d1.ts";
import { applyMigrations, migrationFiles, openMemoryDb, sqliteD1 } from "./sqlite-d1.mjs";
import { DatabaseSync } from "node:sqlite";

function seedPerson(db) {
  db.prepare("INSERT INTO people (name) VALUES (?)").run("Toby");
}

describe("metadata migration", () => {
  it("is the next file in the site migrations convention", () => {
    expect(migrationFiles()).toEqual([
      "0001_schema.sql",
      "0002_tags.sql",
      "0003_drop_categories.sql",
      "0004_metadata.sql",
    ]);
  });

  it("defaults existing rows to an empty metadata map", () => {
    const db = new DatabaseSync(":memory:");
    applyMigrations(db, ["0001_schema.sql", "0002_tags.sql", "0003_drop_categories.sql"]);
    seedPerson(db);
    db.prepare(
      "INSERT INTO expenses (spent_on, name, amount_cents, person_id, settled) VALUES (?, ?, ?, ?, ?)",
    ).run("2026-01-06", "Paint", 1995, 1, 1);
    applyMigrations(db, ["0004_metadata.sql"]);
    const row = db.prepare("SELECT metadata FROM expenses WHERE id = 1").get();
    expect(row.metadata).toBe("{}");
    expect(JSON.parse(row.metadata)).toEqual({});
  });

  it("enforces a partial unique index on source and synci transaction id", () => {
    const db = openMemoryDb();
    seedPerson(db);
    const insert = db.prepare(
      "INSERT INTO expenses (spent_on, name, amount_cents, person_id, settled, metadata) VALUES (?, ?, ?, ?, ?, ?)",
    );
    insert.run("2026-01-06", "Paint", 1995, 1, 1, "{}");
    insert.run("2026-01-07", "Brush", 100, 1, 1, "{}");
    insert.run(
      "2026-01-08",
      "Lamp",
      1250,
      1,
      1,
      JSON.stringify({ source: "synci", "synci.io/transaction-id": "txn-1" }),
    );
    insert.run(
      "2026-01-09",
      "Other source",
      1250,
      1,
      1,
      JSON.stringify({ source: "ing-csv", "synci.io/transaction-id": "txn-1" }),
    );
    expect(() =>
      insert.run(
        "2026-01-10",
        "Copy",
        1250,
        1,
        1,
        JSON.stringify({ source: "synci", "synci.io/transaction-id": "txn-1" }),
      ),
    ).toThrow(/UNIQUE constraint failed/);
    const indexes = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(
      "expenses_source_synci_txn",
    );
    expect(indexes.sql).toContain("json_extract(metadata, '$.source')");
    expect(indexes.sql).toContain('json_extract(metadata, \'$."synci.io/transaction-id"\')');
    expect(indexes.sql).toContain("WHERE");
  });
});

describe("d1 ledger metadata", () => {
  async function ledgerWithPerson() {
    const db = openMemoryDb();
    const ledger = d1Ledger(sqliteD1(db));
    await ledger.addPerson("Toby");
    return { db, ledger };
  }

  it("reads default metadata, filters by selector, and names the duplicate row", async () => {
    const { ledger } = await ledgerWithPerson();
    const plain = await ledger.addExpense({
      spentOn: "2026-01-06",
      name: "Paint",
      amountCents: 1995,
      person: "Toby",
      settled: true,
      tags: [],
    });
    expect(plain.metadata).toEqual({});

    const first = await ledger.addExpense({
      spentOn: "2026-01-07",
      name: "Lamp",
      amountCents: 1250,
      person: "Toby",
      settled: true,
      tags: [],
      metadata: { source: "synci", "synci.io/transaction-id": "txn-1", "synci.io/account-id": "acc-1" },
    });
    await ledger.addExpense({
      spentOn: "2026-01-08",
      name: "Brush",
      amountCents: 250,
      person: "Toby",
      settled: true,
      tags: [],
      metadata: { source: "manual" },
    });

    const selected = await ledger.listExpenses({
      selector: [{ op: "eq", key: "source", value: "synci" }],
      limit: 10,
      offset: 0,
    });
    expect(selected.map((row) => row.name)).toEqual(["Lamp"]);

    const missing = await ledger.listExpenses({
      selector: [{ op: "missing", key: "source" }],
      limit: 10,
      offset: 0,
    });
    expect(missing.map((row) => row.name)).toEqual(["Paint"]);

    await expect(
      ledger.addExpense({
        spentOn: "2026-01-09",
        name: "Copy",
        amountCents: 1250,
        person: "Toby",
        settled: true,
        tags: [],
        metadata: { source: "synci", "synci.io/transaction-id": "txn-1" },
      }),
    ).rejects.toMatchObject({
      code: "duplicate_source_transaction",
      existingId: first.id,
    });
  });

  it("keeps list queries under the D1 bind limit", async () => {
    const { db, ledger } = await ledgerWithPerson();
    const seen = [];
    const original = db.prepare.bind(db);
    db.prepare = (sql) => {
      seen.push(sql);
      return original(sql);
    };
    await ledger.addTag("kitchen");
    await ledger.listExpenses({
      tags: ["kitchen"],
      selector: [
        { op: "eq", key: "source", value: "synci" },
        { op: "eq", key: "synci.io/transaction-id", value: "txn-1" },
      ],
      limit: 10,
      offset: 0,
    });
    const listSql = seen.find((sql) => sql.includes("FROM expenses e") && sql.includes("LIMIT"));
    expect(listSql).toBeTruthy();
    const numbers = [...listSql.matchAll(/\?(\d+)/g)].map((match) => Number(match[1]));
    expect(Math.max(...numbers)).toBeLessThanOrEqual(100);
    expect(listSql).not.toMatch(/expense_id IN \(\?1, \?2/);
  });
});
