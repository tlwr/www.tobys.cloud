import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");

export function migrationFiles() {
  return readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

export function applyMigrations(db, files = migrationFiles()) {
  for (const name of files) {
    db.exec(readFileSync(path.join(migrationsDir, name), "utf8"));
  }
}

export function openMemoryDb(files) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  applyMigrations(db, files);
  return db;
}

function statement(db, sql) {
  let binds = [];
  const stmt = {
    bind(...values) {
      binds = values;
      return stmt;
    },
    async first() {
      return db.prepare(sql).get(...binds) ?? null;
    },
    async all() {
      return { results: db.prepare(sql).all(...binds), success: true, meta: {} };
    },
    async run() {
      const info = db.prepare(sql).run(...binds);
      return {
        success: true,
        meta: {
          changes: Number(info.changes),
          last_row_id: Number(info.lastInsertRowid),
        },
      };
    },
  };
  return stmt;
}

/** Minimal D1 stand-in over node:sqlite so ledger SQL can run in tests. */
export function sqliteD1(db) {
  return {
    prepare(sql) {
      return statement(db, sql);
    },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const item of statements) {
          out.push(await item.run());
        }
        db.exec("COMMIT");
        return out;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
