#!/usr/bin/env node
/**
 * Load the household ledger into the local D1 database.
 * The SQL file stays outside the repository.
 *
 *   npm run db:import:local
 *   npm run db:import:local -- /path/to/expenses-seed.sql
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(site, "../..");
const seed = path.resolve(
  process.argv[2] || path.join(os.homedir(), ".local/share/tobys-cloud/expenses-seed.sql"),
);

const insideRepo = path.relative(repo, seed);
if (insideRepo === "" || (!insideRepo.startsWith("..") && !path.isAbsolute(insideRepo))) {
  console.error("Refusing to import a seed file from inside the repository.");
  process.exit(1);
}
if (!fs.existsSync(seed)) {
  console.error(`Seed file not found: ${seed}`);
  process.exit(1);
}

function wrangler(args) {
  return execFileSync("npx", ["wrangler", ...args], {
    cwd: site,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function results(output) {
  const start = output.indexOf("[");
  if (start < 0) {
    throw new Error("Wrangler did not return JSON.");
  }
  const parsed = JSON.parse(output.slice(start));
  return parsed[0]?.results ?? [];
}

wrangler(["d1", "migrations", "apply", "expenses", "--local", "-y"]);
const existing = results(
  wrangler([
    "d1",
    "execute",
    "expenses",
    "--local",
    "--json",
    "--command",
    "SELECT COUNT(*) AS n FROM expenses",
  ]),
);
const count = Number(existing[0]?.n ?? 0);
if (count > 0) {
  console.log(`Local database already has ${count} expenses. Left it unchanged.`);
  process.exit(0);
}

wrangler(["d1", "execute", "expenses", "--local", "-y", "--file", seed]);
const imported = results(
  wrangler([
    "d1",
    "execute",
    "expenses",
    "--local",
    "--json",
    "--command",
    "SELECT COUNT(*) AS n FROM expenses",
  ]),
);
console.log(`Imported ${Number(imported[0]?.n ?? 0)} expenses into the local database.`);
