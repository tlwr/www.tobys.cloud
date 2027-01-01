import { TAG_ERROR, parseTag } from "./fields";
import {
  METADATA_ERROR,
  copyMetadata,
  parseMetadata,
  sameSourceTransaction,
} from "./metadata";
import { daysFromExpenses } from "./series";
import {
  LedgerError,
  compareExpenses,
  matchesFilter,
  normalizeTags,
  sameName,
  type ExpenseFilter,
  type ExpenseInput,
  type ExpenseRow,
  type Ledger,
  type ListFilter,
  type Named,
  type SummaryBy,
  type SummaryRow,
} from "./ledger";

export function memoryLedger(): Ledger {
  const people: Named[] = [];
  const tags: Named[] = [];
  const expenses: ExpenseRow[] = [];
  let nextId = 1;

  function findNamed(rows: Named[], name: string): Named | undefined {
    return rows.find((row) => sameName(row.name, name));
  }

  function addNamed(rows: Named[], name: string, label: string): Named {
    if (findNamed(rows, name)) {
      throw new LedgerError("duplicate", `${label} already exists.`);
    }
    const row = { id: nextId, name };
    nextId += 1;
    rows.push(row);
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return { ...row };
  }

  function resolveTags(names: readonly string[] | undefined): string[] {
    const resolved: string[] = [];
    for (const name of normalizeTags(names)) {
      const tagName = parseTag(name);
      if (!tagName) {
        throw new LedgerError("invalid_tag", TAG_ERROR);
      }
      const tag = tags.find((row) => row.name === tagName);
      if (!tag) {
        throw new LedgerError("missing_tag", `Unknown tag "${tagName}".`);
      }
      resolved.push(tag.name);
    }
    return resolved;
  }

  function resolve(input: ExpenseInput): ExpenseInput {
    const person = findNamed(people, input.person);
    if (!person) {
      throw new LedgerError("missing_person", `Unknown person "${input.person}".`);
    }
    return {
      ...input,
      person: person.name,
      tags: resolveTags(input.tags),
    };
  }

  function requireMetadata(value: ExpenseInput["metadata"], fallback: ExpenseRow["metadata"]) {
    if (value === undefined) {
      return copyMetadata(fallback);
    }
    const parsed = parseMetadata(value);
    if (!parsed) {
      throw new LedgerError("invalid_metadata", METADATA_ERROR);
    }
    return parsed;
  }

  function duplicateOf(metadata: ExpenseRow["metadata"], exceptId?: number): ExpenseRow | undefined {
    return expenses.find((row) => row.id !== exceptId && sameSourceTransaction(row.metadata, metadata));
  }

  function rejectDuplicate(metadata: ExpenseRow["metadata"], exceptId?: number) {
    const existing = duplicateOf(metadata, exceptId);
    if (!existing) {
      return;
    }
    throw new LedgerError(
      "duplicate_source_transaction",
      `Duplicate source transaction. Expense ${existing.id} already has this source transaction.`,
      existing.id,
    );
  }

  function copy(row: ExpenseRow): ExpenseRow {
    return { ...row, tags: [...row.tags], metadata: copyMetadata(row.metadata) };
  }

  function addGroup(groups: Map<string, SummaryRow>, key: string, row: ExpenseRow) {
    const current = groups.get(key) ?? { key, count: 0, amountCents: 0 };
    current.count += 1;
    current.amountCents += row.amountCents;
    groups.set(key, current);
  }

  function summarize(by: SummaryBy, filter: ExpenseFilter): SummaryRow[] {
    const groups = new Map<string, SummaryRow>();
    for (const row of expenses) {
      if (!matchesFilter(row, filter)) {
        continue;
      }
      if (by === "tag") {
        for (const tag of row.tags) {
          addGroup(groups, tag, row);
        }
        continue;
      }
      const key = by === "year" ? row.spentOn.slice(0, 4) : row.person;
      addGroup(groups, key, row);
    }
    const rows = [...groups.values()];
    if (by === "tag") {
      rows.sort((a, b) => b.amountCents - a.amountCents || a.key.localeCompare(b.key));
    } else {
      rows.sort((a, b) => a.key.localeCompare(b.key));
    }
    return rows;
  }

  return {
    async listPeople() {
      return people.map((row) => ({ ...row }));
    },
    async listTags() {
      return tags.map((row) => ({ ...row }));
    },
    async addPerson(name) {
      return addNamed(people, name, "Person");
    },
    async addTag(name) {
      const tagName = parseTag(name);
      if (!tagName) {
        throw new LedgerError("invalid_tag", TAG_ERROR);
      }
      if (tags.some((row) => row.name === tagName)) {
        throw new LedgerError("duplicate", "Tag already exists.");
      }
      const row = { id: nextId, name: tagName };
      nextId += 1;
      tags.push(row);
      tags.sort((a, b) => a.name.localeCompare(b.name));
      return { ...row };
    },
    async addExpense(input) {
      const resolved = resolve(input);
      const metadata = requireMetadata(input.metadata, {});
      rejectDuplicate(metadata);
      const row: ExpenseRow = { ...resolved, id: nextId, tags: [...resolved.tags], metadata };
      nextId += 1;
      expenses.push(row);
      return copy(row);
    },
    async updateExpense(id, input) {
      const index = expenses.findIndex((row) => row.id === id);
      if (index < 0) {
        throw new LedgerError("not_found", "Expense not found.");
      }
      const resolved = resolve(input);
      const metadata = requireMetadata(input.metadata, expenses[index].metadata);
      rejectDuplicate(metadata, id);
      const row: ExpenseRow = { ...resolved, id, tags: [...resolved.tags], metadata };
      expenses[index] = row;
      return copy(row);
    },
    async deleteExpense(id) {
      const index = expenses.findIndex((row) => row.id === id);
      if (index < 0) {
        throw new LedgerError("not_found", "Expense not found.");
      }
      expenses.splice(index, 1);
    },
    async getExpense(id) {
      const row = expenses.find((item) => item.id === id);
      return row ? copy(row) : null;
    },
    async listExpenses(filter: ListFilter) {
      return expenses
        .filter((row) => matchesFilter(row, filter))
        .sort((a, b) => compareExpenses(a, b, filter.sort))
        .slice(filter.offset, filter.offset + filter.limit)
        .map(copy);
    },
    async series(filter) {
      return daysFromExpenses(expenses.filter((row) => matchesFilter(row, filter)));
    },
    async summarize(by, filter) {
      return summarize(by, filter);
    },
  };
}
