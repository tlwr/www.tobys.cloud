import { matchesSelector, type LabelClause, type Metadata } from "./metadata";

export type Named = { id: number; name: string };

export type ExpenseInput = {
  spentOn: string;
  name: string;
  amountCents: number;
  person: string;
  settled: boolean;
  tags: string[];
  /** Omit on update to leave the stored map unchanged. */
  metadata?: Metadata;
};

export type ExpenseRow = Omit<ExpenseInput, "metadata"> & { id: number; metadata: Metadata };

export type SummaryRow = { key: string; count: number; amountCents: number };

export type SeriesTag = { tag: string; count: number; amountCents: number };

/** One day of the ledger. Tag amounts overlap when an expense has more than one tag. */
export type SeriesDay = {
  date: string;
  count: number;
  amountCents: number;
  untaggedCount: number;
  untaggedCents: number;
  tags: SeriesTag[];
};

export type ExpenseFilter = {
  from?: string;
  to?: string;
  person?: string;
  /** Every tag must be present. An empty list does not filter. */
  tags?: string[];
  /** Kubernetes equality selector clauses. Every clause must match. */
  selector?: LabelClause[];
};

/** Dedupe and sort. Comparison is exact, not case-insensitive. */
export function normalizeTags(tags: readonly string[] | undefined): string[] {
  return [...new Set(tags ?? [])].sort((a, b) => a.localeCompare(b));
}

export type ExpenseSortColumn = "date" | "name" | "person" | "settled" | "amount";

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
    case "person":
      return left.person.localeCompare(right.person, undefined, { sensitivity: "accent" });
    case "settled":
      return Number(left.settled) - Number(right.settled);
    case "amount":
      return left.amountCents - right.amountCents;
  }
}

/** `tag` groups overlap: one expense is counted under each of its tags. */
export type SummaryBy = "year" | "person" | "tag";

export type LedgerErrorCode =
  | "duplicate"
  | "duplicate_source_transaction"
  | "missing_person"
  | "missing_tag"
  | "invalid_tag"
  | "invalid_metadata"
  | "not_found";

export class LedgerError extends Error {
  readonly code: LedgerErrorCode;
  readonly existingId?: number;

  constructor(code: LedgerErrorCode, message: string, existingId?: number) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
    this.existingId = existingId;
  }
}

export type Ledger = {
  listPeople(): Promise<Named[]>;
  listTags(): Promise<Named[]>;
  addPerson(name: string): Promise<Named>;
  addTag(name: string): Promise<Named>;
  addExpense(input: ExpenseInput): Promise<ExpenseRow>;
  updateExpense(id: number, input: ExpenseInput): Promise<ExpenseRow>;
  deleteExpense(id: number): Promise<void>;
  getExpense(id: number): Promise<ExpenseRow | null>;
  listExpenses(filter: ListFilter): Promise<ExpenseRow[]>;
  /** Daily totals for the filter, including the date window. */
  series(filter: ExpenseFilter): Promise<SeriesDay[]>;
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
  if (filter.person && !sameName(row.person, filter.person)) {
    return false;
  }
  const required = normalizeTags(filter.tags);
  if (required.length > 0) {
    const present = new Set(row.tags);
    for (const tag of required) {
      if (!present.has(tag)) {
        return false;
      }
    }
  }
  return matchesSelector(row.metadata, filter.selector);
}
