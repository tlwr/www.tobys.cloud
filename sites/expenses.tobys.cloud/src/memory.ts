import {
  LedgerError,
  compareExpenses,
  matchesFilter,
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
  const categories: Named[] = [];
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

  function resolve(input: ExpenseInput): ExpenseInput {
    const category = findNamed(categories, input.category);
    if (!category) {
      throw new LedgerError("missing_category", `Unknown category "${input.category}".`);
    }
    const person = findNamed(people, input.person);
    if (!person) {
      throw new LedgerError("missing_person", `Unknown person "${input.person}".`);
    }
    return { ...input, category: category.name, person: person.name };
  }

  function summarize(by: SummaryBy, filter: ExpenseFilter): SummaryRow[] {
    const groups = new Map<string, SummaryRow>();
    for (const row of expenses) {
      if (!matchesFilter(row, filter)) {
        continue;
      }
      const key = by === "year" ? row.spentOn.slice(0, 4) : by === "category" ? row.category : row.person;
      const current = groups.get(key) ?? { key, count: 0, amountCents: 0 };
      current.count += 1;
      current.amountCents += row.amountCents;
      groups.set(key, current);
    }
    const rows = [...groups.values()];
    if (by === "year") {
      rows.sort((a, b) => a.key.localeCompare(b.key));
    } else if (by === "category") {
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
    async listCategories() {
      return categories.map((row) => ({ ...row }));
    },
    async addPerson(name) {
      return addNamed(people, name, "Person");
    },
    async addCategory(name) {
      return addNamed(categories, name, "Category");
    },
    async addExpense(input) {
      const resolved = resolve(input);
      const row = { ...resolved, id: nextId };
      nextId += 1;
      expenses.push(row);
      return { ...row };
    },
    async updateExpense(id, input) {
      const index = expenses.findIndex((row) => row.id === id);
      if (index < 0) {
        throw new LedgerError("not_found", "Expense not found.");
      }
      const resolved = resolve(input);
      const row = { ...resolved, id };
      expenses[index] = row;
      return { ...row };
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
      return row ? { ...row } : null;
    },
    async listExpenses(filter: ListFilter) {
      return expenses
        .filter((row) => matchesFilter(row, filter))
        .sort((a, b) => compareExpenses(a, b, filter.sort))
        .slice(filter.offset, filter.offset + filter.limit)
        .map((row) => ({ ...row }));
    },
    async summarize(by, filter) {
      return summarize(by, filter);
    },
  };
}
