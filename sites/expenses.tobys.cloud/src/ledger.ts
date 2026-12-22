export type Named = { id: number; name: string };

export type ExpenseInput = {
  spentOn: string;
  name: string;
  amountCents: number;
  category: string;
  person: string;
  settled: boolean;
};

export type ExpenseRow = ExpenseInput & { id: number };

export type SummaryRow = { key: string; count: number; amountCents: number };

export type ExpenseFilter = {
  from?: string;
  to?: string;
  category?: string;
  person?: string;
};

export type ExpenseSortColumn = "date" | "name" | "category" | "person" | "settled" | "amount";

export type ExpenseSort = { column: ExpenseSortColumn; direction: "asc" | "desc" };

export type ListFilter = ExpenseFilter & {
  limit: number;
  offset: number;
  sort?: ExpenseSort;
};

export function parseExpenseSort(column: string, direction: string): ExpenseSort | undefined {
  if (direction !== "asc" && direction !== "desc") {
    return undefined;
  }
  switch (column) {
    case "date":
    case "name":
    case "category":
    case "person":
    case "settled":
    case "amount":
      return { column, direction };
    default:
      return undefined;
  }
}

/** Off, then ascending, then descending, then off again. A new column starts at ascending. */
export function nextExpenseSort(
  current: ExpenseSort | undefined,
  column: ExpenseSortColumn,
): ExpenseSort | undefined {
  if (!current || current.column !== column) {
    return { column, direction: "asc" };
  }
  if (current.direction === "asc") {
    return { column, direction: "desc" };
  }
  return undefined;
}

export function compareExpenses(left: ExpenseRow, right: ExpenseRow, sort?: ExpenseSort): number {
  if (!sort) {
    return right.spentOn.localeCompare(left.spentOn) || right.id - left.id;
  }
  const direction = sort.direction === "asc" ? 1 : -1;
  const primary = compareColumn(left, right, sort.column);
  if (primary !== 0) {
    return primary * direction;
  }
  return (left.id - right.id) * direction;
}

function compareColumn(left: ExpenseRow, right: ExpenseRow, column: ExpenseSortColumn): number {
  switch (column) {
    case "date":
      return left.spentOn.localeCompare(right.spentOn);
    case "name":
      return left.name.localeCompare(right.name, undefined, { sensitivity: "accent" });
    case "category":
      return left.category.localeCompare(right.category, undefined, { sensitivity: "accent" });
    case "person":
      return left.person.localeCompare(right.person, undefined, { sensitivity: "accent" });
    case "settled":
      return Number(left.settled) - Number(right.settled);
    case "amount":
      return left.amountCents - right.amountCents;
  }
}

export type SummaryBy = "year" | "category" | "person";

export class LedgerError extends Error {
  readonly code: "duplicate" | "missing_category" | "missing_person" | "not_found";

  constructor(
    code: "duplicate" | "missing_category" | "missing_person" | "not_found",
    message: string,
  ) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
  }
}

export type Ledger = {
  listPeople(): Promise<Named[]>;
  listCategories(): Promise<Named[]>;
  addPerson(name: string): Promise<Named>;
  addCategory(name: string): Promise<Named>;
  addExpense(input: ExpenseInput): Promise<ExpenseRow>;
  updateExpense(id: number, input: ExpenseInput): Promise<ExpenseRow>;
  deleteExpense(id: number): Promise<void>;
  getExpense(id: number): Promise<ExpenseRow | null>;
  listExpenses(filter: ListFilter): Promise<ExpenseRow[]>;
  summarize(by: SummaryBy, filter: ExpenseFilter): Promise<SummaryRow[]>;
};

export function sameName(left: string, right: string): boolean {
  return left.localeCompare(right, undefined, { sensitivity: "accent" }) === 0;
}

export function matchesFilter(row: ExpenseRow, filter: ExpenseFilter): boolean {
  if (filter.from && row.spentOn < filter.from) {
    return false;
  }
  if (filter.to && row.spentOn > filter.to) {
    return false;
  }
  if (filter.category && !sameName(row.category, filter.category)) {
    return false;
  }
  if (filter.person && !sameName(row.person, filter.person)) {
    return false;
  }
  return true;
}
