import { flash, nav, siteHeader, stylesheetLink } from "@tobys/ui";
import { formatAmountInput, formatEuros } from "./fields";
import {
  nextExpenseSort,
  type ExpenseInput,
  type ExpenseRow,
  type ExpenseSort,
  type ExpenseSortColumn,
  type Named,
  type SummaryRow,
} from "./ledger";

export type ExpenseDraft = ExpenseInput & { amountText?: string };

export type WebFilter = { from: string; to: string; category: string; person: string };

type Page = "expenses" | "new" | "reports" | "admin" | "edit";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function item(href: string, label: string, current: boolean): string {
  const aria = current ? ` aria-current="page"` : "";
  return `<a href="${href}"${aria}>${escapeHtml(label)}</a>`;
}

function layout(opts: {
  email: string;
  write: boolean;
  page: Page;
  body: string;
  notice?: string;
  alert?: string;
}): string {
  const links = [
    item("/expenses", "Expenses", opts.page === "expenses" || opts.page === "edit"),
    opts.write ? item("/expenses/new", "Add expense", opts.page === "new") : "",
    item("/reports", "Reports", opts.page === "reports"),
    opts.write ? item("/admin", "Admin", opts.page === "admin") : "",
  ]
    .filter(Boolean)
    .join("\n");
  const navigation = nav(
    `${links}
     <form method="post" action="/logout" class="inline"><button type="submit">Log out</button></form>
     <span class="who">${escapeHtml(opts.email)}</span>`,
  );
  const flashes = [
    opts.notice ? flash("ok", escapeHtml(opts.notice)) : "",
    opts.alert ? flash("error", escapeHtml(opts.alert)) : "",
  ]
    .filter(Boolean)
    .join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Expenses</title>
  ${stylesheetLink()}
  <style>
    .wrap { max-width: min(88rem, 96vw); margin: 0 auto; padding: 2rem 1rem; overflow-x: auto; }
    nav .who { margin-left: auto; color: var(--muted); }
    form.inline { display: inline; }
    th, td { white-space: nowrap; }
    table.data th,
    table.data td { text-transform: uppercase; letter-spacing: 0.04em; }
    table.data tbody tr:hover td {
      background: var(--accent);
      color: var(--accent-text);
    }
    table.data tbody tr:hover a {
      color: var(--accent-text);
      border-bottom-color: var(--accent-text);
    }
    .control { margin: 1rem 0; }
    .section + .section { margin-top: 2.5rem; }
  </style>
</head>
<body>
  <div class="wrap">
    ${siteHeader("Expenses", navigation)}
    ${flashes}
    ${opts.body}
  </div>
</body>
</html>`;
}

function control(buttonHtml: string): string {
  return `<div class="control">${buttonHtml}</div>`;
}

function options(rows: Named[], selected: string): string {
  return rows
    .map((row) => {
      const current = row.name === selected ? " selected" : "";
      return `<option value="${escapeHtml(row.name)}"${current}>${escapeHtml(row.name)}</option>`;
    })
    .join("");
}

export function expensesHref(parts: Partial<WebFilter> & { sort?: ExpenseSort }): string {
  const params = new URLSearchParams();
  if (parts.from) {
    params.set("from", parts.from);
  }
  if (parts.to) {
    params.set("to", parts.to);
  }
  if (parts.category) {
    params.set("category", parts.category);
  }
  if (parts.person) {
    params.set("person", parts.person);
  }
  if (parts.sort) {
    params.set("sort", parts.sort.column);
    params.set("order", parts.sort.direction);
  }
  const query = params.toString();
  return query ? `/expenses?${query}` : "/expenses";
}

function expenseFields(input: ExpenseDraft, categories: Named[], people: Named[]): string {
  const amount =
    input.amountText !== undefined
      ? input.amountText
      : input.amountCents > 0
        ? formatAmountInput(input.amountCents)
        : "";
  return `<label for="date">Date</label>
    <input class="field" id="date" name="date" type="date" required value="${escapeHtml(input.spentOn)}">
    <label for="name">Name</label>
    <input class="field" id="name" name="name" required value="${escapeHtml(input.name)}">
    <label for="amount">Amount (EUR)</label>
    <input class="field" id="amount" name="amount" inputmode="decimal" required value="${escapeHtml(amount)}">
    <label for="category">Category</label>
    <select class="field" id="category" name="category" required>${options(categories, input.category)}</select>
    <label for="person">Paid by</label>
    <select class="field" id="person" name="person" required>${options(people, input.person)}</select>
    <label><input type="checkbox" name="settled" value="yes"${input.settled ? " checked" : ""}> Overdracht</label>`;
}

function listNote(opts: {
  shown: number;
  matched: number;
  all: number;
  cents: number;
  filtered: boolean;
  sorted: boolean;
}): string {
  const money = escapeHtml(formatEuros(opts.cents));
  if (opts.shown < opts.matched) {
    const noun = opts.filtered ? "matching expenses" : "expenses";
    const latest = opts.sorted ? "" : "the latest ";
    return `<p>Showing ${latest}${opts.shown} of ${opts.matched} ${noun}, ${money} on this page.</p>`;
  }
  if (opts.filtered) {
    return `<p>Showing ${opts.shown} of ${opts.all} expenses, ${money}. <a href="/expenses">All expenses</a></p>`;
  }
  const noun = opts.shown === 1 ? "expense" : "expenses";
  return `<p>${opts.shown} ${noun}, ${money}.</p>`;
}

function filterCaption(filter: WebFilter): string {
  const parts: string[] = [];
  if (filter.category) {
    parts.push(`Category ${escapeHtml(filter.category)}`);
  }
  if (filter.person) {
    parts.push(`Paid by ${escapeHtml(filter.person)}`);
  }
  if (filter.from) {
    parts.push(`From ${escapeHtml(filter.from)}`);
  }
  if (filter.to) {
    parts.push(`To ${escapeHtml(filter.to)}`);
  }
  if (parts.length === 0) {
    return "";
  }
  return `<p>${parts.join(", ")}.</p>`;
}

function summaryTable(title: string, rows: string): string {
  const body = rows || `<tr><td colspan="3">No expenses</td></tr>`;
  return `<h2>${escapeHtml(title)}</h2>
    <table class="data"><thead><tr><th></th><th>Entries</th><th>Total</th></tr></thead><tbody>${body}</tbody></table>`;
}

const EXPENSE_COLUMNS: { key: ExpenseSortColumn; label: string }[] = [
  { key: "date", label: "Date" },
  { key: "name", label: "Name" },
  { key: "category", label: "Category" },
  { key: "person", label: "Paid by" },
  { key: "settled", label: "Overdracht" },
  { key: "amount", label: "Amount" },
];

function columnHeader(column: (typeof EXPENSE_COLUMNS)[number], filter: WebFilter, sort?: ExpenseSort): string {
  const next = nextExpenseSort(sort, column.key);
  const href = expensesHref({ ...filter, sort: next });
  const active = sort?.column === column.key;
  const aria = !active ? "none" : sort.direction === "asc" ? "ascending" : "descending";
  const mark = !active ? "" : ` <span aria-hidden="true">${sort.direction === "asc" ? "↑" : "↓"}</span>`;
  return `<th aria-sort="${aria}"><a href="${escapeHtml(href)}">${escapeHtml(column.label)}${mark}</a></th>`;
}

function columnCell(row: ExpenseRow, key: ExpenseSortColumn, write: boolean): string {
  switch (key) {
    case "date":
      return escapeHtml(row.spentOn);
    case "name":
      return write
        ? `<a href="/expenses/${row.id}">${escapeHtml(row.name)}</a>`
        : escapeHtml(row.name);
    case "category":
      return `<a href="${escapeHtml(expensesHref({ category: row.category }))}">${escapeHtml(row.category)}</a>`;
    case "person":
      return `<a href="${escapeHtml(expensesHref({ person: row.person }))}">${escapeHtml(row.person)}</a>`;
    case "settled":
      return row.settled ? "yes" : "no";
    case "amount":
      return escapeHtml(formatEuros(row.amountCents));
  }
}

export function expensesHtml(opts: {
  email: string;
  write: boolean;
  expenses: ExpenseRow[];
  shown: number;
  matched: number;
  all: number;
  cents: number;
  filtered: boolean;
  filter: WebFilter;
  sort?: ExpenseSort;
  notice: string;
}): string {
  const headers = EXPENSE_COLUMNS.map((column) => columnHeader(column, opts.filter, opts.sort)).join("");
  const rows = opts.expenses
    .map((row) => {
      const cells = EXPENSE_COLUMNS.map((column) => `<td>${columnCell(row, column.key, opts.write)}</td>`).join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  const body = `${listNote({ ...opts, sorted: Boolean(opts.sort) })}
    ${filterCaption(opts.filter)}
    <table class="data">
      <thead><tr>${headers}</tr></thead>
      <tbody>${rows || `<tr><td colspan="${EXPENSE_COLUMNS.length}">No expenses</td></tr>`}</tbody>
    </table>`;
  return layout({
    email: opts.email,
    write: opts.write,
    page: "expenses",
    body,
    notice: opts.notice,
  });
}

export function newExpenseHtml(opts: {
  email: string;
  categories: Named[];
  people: Named[];
  draft: ExpenseDraft;
  alert: string;
}): string {
  const body = `<h2>Add expense</h2>
    <form method="post" action="/expenses">
      ${expenseFields(opts.draft, opts.categories, opts.people)}
      ${control(`<button class="btn btn-primary" type="submit">Add</button>`)}
    </form>
    <p><a href="/expenses">Back</a></p>`;
  return layout({
    email: opts.email,
    write: true,
    page: "new",
    body,
    alert: opts.alert,
  });
}

function nameList(rows: Named[]): string {
  if (rows.length === 0) {
    return "<p>None yet.</p>";
  }
  return `<ul>${rows.map((row) => `<li>${escapeHtml(row.name)}</li>`).join("")}</ul>`;
}

export function adminHtml(opts: {
  email: string;
  categories: Named[];
  people: Named[];
  categoryName: string;
  personName: string;
  notice: string;
  alert: string;
}): string {
  const body = `<section class="section">
      <h2>Add category</h2>
      <form method="post" action="/categories">
        <label for="category-name">Name</label>
        <input class="field" id="category-name" name="name" required value="${escapeHtml(opts.categoryName)}">
        ${control(`<button class="btn" type="submit">Add category</button>`)}
      </form>
      ${nameList(opts.categories)}
    </section>
    <section class="section">
      <h2>Add person</h2>
      <form method="post" action="/people">
        <label for="person-name">Name</label>
        <input class="field" id="person-name" name="name" required value="${escapeHtml(opts.personName)}">
        ${control(`<button class="btn" type="submit">Add person</button>`)}
      </form>
      ${nameList(opts.people)}
    </section>`;
  return layout({
    email: opts.email,
    write: true,
    page: "admin",
    body,
    notice: opts.notice,
    alert: opts.alert,
  });
}

function filterForm(filter: WebFilter, categories: Named[], people: Named[]): string {
  return `<form method="get" action="/reports">
      <label for="from">From</label>
      <input class="field" id="from" name="from" type="date" value="${escapeHtml(filter.from)}">
      <label for="to">To</label>
      <input class="field" id="to" name="to" type="date" value="${escapeHtml(filter.to)}">
      <label for="filter-category">Category</label>
      <select class="field" id="filter-category" name="category">
        <option value="">All</option>
        ${options(categories, filter.category)}
      </select>
      <label for="filter-person">Paid by</label>
      <select class="field" id="filter-person" name="person">
        <option value="">All</option>
        ${options(people, filter.person)}
      </select>
      ${control(`<button class="btn" type="submit">Filter</button>`)}
    </form>`;
}

export function reportsHtml(opts: {
  email: string;
  write: boolean;
  categories: Named[];
  people: Named[];
  years: SummaryRow[];
  byCategory: SummaryRow[];
  filter: WebFilter;
}): string {
  const years = opts.years
    .map((row) => {
      const label = /^\d{4}$/.test(row.key)
        ? `<a href="${escapeHtml(expensesHref({
            from: `${row.key}-01-01`,
            to: `${row.key}-12-31`,
            category: opts.filter.category,
            person: opts.filter.person,
          }))}">${escapeHtml(row.key)}</a>`
        : escapeHtml(row.key);
      return `<tr><td>${label}</td><td>${row.count}</td><td>${escapeHtml(formatEuros(row.amountCents))}</td></tr>`;
    })
    .join("");
  const categories = opts.byCategory
    .map((row) => {
      const href = expensesHref({ ...opts.filter, category: row.key });
      return `<tr><td><a href="${escapeHtml(href)}">${escapeHtml(row.key)}</a></td><td>${row.count}</td><td>${escapeHtml(formatEuros(row.amountCents))}</td></tr>`;
    })
    .join("");
  const body = `${filterForm(opts.filter, opts.categories, opts.people)}
    <p><a href="${escapeHtml(expensesHref(opts.filter))}">Show these expenses</a></p>
    ${summaryTable("Year", years)}
    ${summaryTable("Category", categories)}`;
  return layout({
    email: opts.email,
    write: opts.write,
    page: "reports",
    body,
  });
}

export function editHtml(opts: {
  email: string;
  expense: ExpenseRow;
  categories: Named[];
  people: Named[];
  alert: string;
}): string {
  const body = `<h2>${escapeHtml(opts.expense.name)}</h2>
    <form method="post" action="/expenses/${opts.expense.id}">
      ${expenseFields(opts.expense, opts.categories, opts.people)}
      ${control(`<button class="btn btn-primary" type="submit">Save</button>`)}
    </form>
    <form method="post" action="/expenses/${opts.expense.id}/delete">
      ${control(`<button class="btn" type="submit">Delete</button>`)}
    </form>
    <p><a href="/expenses">Back</a></p>`;
  return layout({
    email: opts.email,
    write: true,
    page: "edit",
    body,
    alert: opts.alert,
  });
}
