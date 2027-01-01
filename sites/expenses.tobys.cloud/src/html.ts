import { flash, nav, pwaHead, PWA_VIEWPORT, siteHeader, stylesheetLink } from "@tobys/ui";
import { CHART_SCRIPT } from "./chart";
import { formatAmountInput, formatEuros } from "./fields";
import {
  nextExpenseSort,
  normalizeTags,
  type ExpenseInput,
  type ExpenseRow,
  type ExpenseSort,
  type ExpenseSortColumn,
  type Named,
  type SummaryRow,
} from "./ledger";
import { axisLabel, bucketLines, type BucketUnit, type ChartBucket } from "./series";

export type ExpenseDraft = ExpenseInput & { amountText?: string };

export type WebFilter = { from: string; to: string; person: string; tags: string[] };

/** Names longer than this are clipped on screen. The copied text stays the full name. */
const NAME_CAP = 48;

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
  script?: string;
  nonce?: string;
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
  const script =
    opts.script && opts.nonce
      ? `<script nonce="${escapeHtml(opts.nonce)}">${opts.script}</script>`
      : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="${PWA_VIEWPORT}">
  <title>Expenses</title>
  ${pwaHead({ shortTitle: "Expenses", themeLight: "#f2f0ec", themeDark: "#111111" })}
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
    fieldset.tags { border: 0; margin: 1rem 0; padding: 0; }
    fieldset.tags label { display: inline-block; margin: 0 1rem 0.5rem 0; }
    select[multiple].field { min-height: 6rem; }
    /* .clip draws the ellipsis and is not copied. .full is the expense name on the clipboard. */
    .name {
      display: inline-block;
      max-width: 48ch;
      position: relative;
      vertical-align: bottom;
      white-space: nowrap;
    }
    .name .clip {
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
      user-select: none;
    }
    .name .full {
      position: absolute;
      inset: 0;
      overflow: hidden;
      white-space: nowrap;
      color: transparent;
    }
    table.data tbody tr:hover .name .full { color: transparent; }
    table.meta { margin: 1.5rem 0 1rem; }
    table.meta th,
    table.meta td {
      text-transform: none;
      letter-spacing: 0;
      white-space: normal;
    }
    table.meta td.key { color: var(--muted); width: 40%; }
    figure.series {
      position: relative;
      margin: 0 0 1.5rem;
      font-family: var(--font-ui);
      text-transform: none;
      letter-spacing: 0;
    }
    figure.series .plot {
      display: flex;
      align-items: flex-end;
      height: 160px;
      border-bottom: 1px solid var(--border);
      gap: 2px;
      touch-action: none;
      user-select: none;
    }
    figure.series .bar {
      flex: 1 1 0;
      height: 100%;
      display: flex;
      align-items: flex-end;
      justify-content: center;
      min-width: 0;
    }
    figure.series a.bar { border: 0; color: inherit; }
    figure.series .fill {
      width: 100%;
      max-width: 36px;
      height: var(--h, 0%);
      background: var(--accent);
    }
    figure.series .bar:hover .fill,
    figure.series .bar:focus .fill { background: var(--fg); }
    figure.series .bar.picked { background: color-mix(in srgb, var(--fg) 12%, transparent); }
    figure.series .axis { position: relative; height: 1.2rem; margin-top: 0.25rem; }
    figure.series .axis span {
      position: absolute;
      top: 0;
      color: var(--muted);
      font-size: 0.75rem;
      white-space: nowrap;
    }
    figure.series .axis span.mid { transform: translateX(-50%); }
    figure.series .axis span.end { transform: translateX(-100%); }
    .hint { color: var(--muted); font-size: 0.75rem; margin: 0.4rem 0 1rem; }
    figure.series .hint { margin: 0.4rem 0 0; }
    figure.series .tip {
      position: absolute;
      z-index: 2;
      background: var(--bg);
      color: var(--fg);
      border: 1px solid var(--border);
      padding: 0.5rem 0.6rem;
      font-size: 0.75rem;
      line-height: 1.4;
      pointer-events: none;
      max-width: 16rem;
    }
    figure.series .tip p { margin: 0; }
    figure.series .tip .tip-label { font-weight: 700; }
  </style>
</head>
<body>
  <div class="wrap">
    ${siteHeader("Expenses", navigation)}
    ${flashes}
    ${opts.body}
    ${script}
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
  if (parts.person) {
    params.set("person", parts.person);
  }
  for (const tag of normalizeTags(parts.tags)) {
    params.append("tag", tag);
  }
  if (parts.sort) {
    params.set("sort", parts.sort.column);
    params.set("order", parts.sort.direction);
  }
  const query = params.toString();
  return query ? `/expenses?${query}` : "/expenses";
}

function tagChoices(tags: Named[], selected: string[]): string {
  if (tags.length === 0) {
    return `<p>No tags yet. <a href="/admin">Add a tag</a> on the Admin page.</p>`;
  }
  const chosen = new Set(selected);
  const boxes = tags
    .map((tag) => {
      const checked = chosen.has(tag.name) ? " checked" : "";
      return `<label><input type="checkbox" name="tag" value="${escapeHtml(tag.name)}"${checked}> ${escapeHtml(tag.name)}</label>`;
    })
    .join("");
  return `<fieldset class="tags"><legend>Tags</legend>${boxes}</fieldset>`;
}

function expenseFields(input: ExpenseDraft, people: Named[], tags: Named[]): string {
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
    <label for="person">Paid by</label>
    <select class="field" id="person" name="person" required>${options(people, input.person)}</select>
    ${tagChoices(tags, input.tags)}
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
  if (filter.person) {
    parts.push(`Paid by ${escapeHtml(filter.person)}`);
  }
  for (const tag of filter.tags) {
    parts.push(`Tag ${escapeHtml(tag)}`);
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

function summaryTable(title: string, rows: string, note = "", empty = "No expenses"): string {
  const body = rows || `<tr><td colspan="3">${escapeHtml(empty)}</td></tr>`;
  return `<h2>${escapeHtml(title)}</h2>
    ${note}
    <table class="data"><thead><tr><th></th><th>Entries</th><th>Total</th></tr></thead><tbody>${body}</tbody></table>`;
}

const EXPENSE_COLUMNS: { key: ExpenseSortColumn; label: string }[] = [
  { key: "date", label: "Date" },
  { key: "name", label: "Name" },
  { key: "person", label: "Paid by" },
  { key: "settled", label: "Overdracht" },
  { key: "amount", label: "Amount" },
];

const TAG_HEADER = "<th>Tags</th>";

function columnHeader(column: (typeof EXPENSE_COLUMNS)[number], filter: WebFilter, sort?: ExpenseSort): string {
  const next = nextExpenseSort(sort, column.key);
  const href = expensesHref({ ...filter, sort: next });
  const active = sort?.column === column.key;
  const aria = !active ? "none" : sort.direction === "asc" ? "ascending" : "descending";
  const mark = !active ? "" : ` <span aria-hidden="true">${sort.direction === "asc" ? "↑" : "↓"}</span>`;
  return `<th aria-sort="${aria}"><a href="${escapeHtml(href)}">${escapeHtml(column.label)}${mark}</a></th>`;
}

function tagLinks(row: ExpenseRow): string {
  return row.tags
    .map((tag) => `<a href="${escapeHtml(expensesHref({ tags: [tag] }))}">${escapeHtml(tag)}</a>`)
    .join(" ");
}

function clippedName(name: string, write: boolean, id: number): string {
  const text = escapeHtml(name);
  const title = name.length > NAME_CAP ? ` title="${text}"` : "";
  const body = `<span class="clip" aria-hidden="true">${text}</span><span class="full">${text}</span>`;
  return write ? `<a class="name" href="/expenses/${id}"${title}>${body}</a>` : `<span class="name"${title}>${body}</span>`;
}

function chartBase(filter: WebFilter, sort?: ExpenseSort): string {
  return expensesHref({ person: filter.person, tags: filter.tags, sort });
}

function barHeight(cents: number, max: number): string {
  if (cents <= 0 || max <= 0) {
    return "0%";
  }
  const pct = Math.max(1.5, (cents / max) * 100);
  return `${Math.round(pct * 10) / 10}%`;
}

function tickIndexes(count: number): number[] {
  const limit = 6;
  if (count <= limit) {
    return Array.from({ length: count }, (_, index) => index);
  }
  const indexes: number[] = [];
  for (let slot = 0; slot < limit; slot += 1) {
    indexes.push(Math.round((slot * (count - 1)) / (limit - 1)));
  }
  return [...new Set(indexes)];
}

function axisHtml(buckets: ChartBucket[], unit: BucketUnit): string {
  const showYear = buckets[0].from.slice(0, 4) !== buckets[buckets.length - 1].to.slice(0, 4);
  const last = buckets.length - 1;
  const ticks = tickIndexes(buckets.length)
    .map((index) => {
      const place = last === 0 || (index !== 0 && index !== last) ? "mid" : index === 0 ? "start" : "end";
      const left = last === 0 ? 50 : Math.round((index / last) * 1000) / 10;
      return `<span class="${place}" style="left: ${left}%">${escapeHtml(axisLabel(buckets[index], unit, showYear))}</span>`;
    })
    .join("");
  return `<div class="axis">${ticks}</div>`;
}

function barHtml(bucket: ChartBucket, filter: WebFilter, sort: ExpenseSort | undefined, max: number): string {
  const lines = bucketLines(bucket);
  const tip = escapeHtml(JSON.stringify(lines));
  const title = escapeHtml(lines.join(" · "));
  const label = escapeHtml(`${lines[0]}, ${lines[1]}`);
  const attrs = [
    'class="bar"',
    `data-from="${escapeHtml(bucket.from)}"`,
    `data-to="${escapeHtml(bucket.to)}"`,
    `data-tip="${tip}"`,
    `title="${title}"`,
    `aria-label="${label}"`,
  ].join(" ");
  const fill = `<span class="fill" style="--h: ${barHeight(bucket.amountCents, max)}" aria-hidden="true"></span>`;
  const href = expensesHref({
    from: bucket.from,
    to: bucket.to,
    person: filter.person,
    tags: filter.tags,
    sort,
  });
  return `<a ${attrs} href="${escapeHtml(href)}" draggable="false">${fill}</a>`;
}

function seriesChart(opts: {
  series: { unit: BucketUnit; buckets: ChartBucket[] };
  filter: WebFilter;
  sort?: ExpenseSort;
}): { html: string; script: boolean } {
  const base = chartBase(opts.filter, opts.sort);
  const dated = Boolean(opts.filter.from || opts.filter.to);
  const { unit, buckets } = opts.series;
  if (buckets.length === 0) {
    if (!dated) {
      return { html: "", script: false };
    }
    return {
      html: `<p class="hint">No expenses in these dates. <a href="${escapeHtml(base)}">All dates</a></p>`,
      script: false,
    };
  }
  const max = buckets.reduce((peak, bucket) => Math.max(peak, bucket.amountCents), 0);
  const bars = buckets.map((bucket) => barHtml(bucket, opts.filter, opts.sort, max)).join("");
  const action =
    buckets.length > 2
      ? " Drag across the bars to filter the list, or choose one bar."
      : " Choose a bar to filter the list.";
  const clear = dated ? ` <a href="${escapeHtml(base)}">All dates</a>` : "";
  return {
    html: `<figure class="series" data-base="${escapeHtml(base)}" aria-label="Expenses by ${unit}">
      <div class="plot">${bars}</div>
      ${axisHtml(buckets, unit)}
      <p class="hint">Each bar is a ${unit}.${action}${clear}</p>
      <div class="tip" hidden></div>
    </figure>`,
    script: true,
  };
}

function columnCell(row: ExpenseRow, key: ExpenseSortColumn, write: boolean): string {
  switch (key) {
    case "date":
      return escapeHtml(row.spentOn);
    case "name":
      return clippedName(row.name, write, row.id);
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
  series: { unit: BucketUnit; buckets: ChartBucket[] };
  nonce: string;
}): string {
  const chart = seriesChart({ series: opts.series, filter: opts.filter, sort: opts.sort });
  const headers = EXPENSE_COLUMNS.map((column) => {
    const cell = columnHeader(column, opts.filter, opts.sort);
    return column.key === "person" ? `${TAG_HEADER}${cell}` : cell;
  }).join("");
  const rows = opts.expenses
    .map((row) => {
      const cells = EXPENSE_COLUMNS.map((column) => {
        const cell = `<td>${columnCell(row, column.key, opts.write)}</td>`;
        return column.key === "person" ? `<td>${tagLinks(row)}</td>${cell}` : cell;
      }).join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  const body = `${chart.html}
    ${listNote({ ...opts, sorted: Boolean(opts.sort) })}
    ${filterCaption(opts.filter)}
    <table class="data">
      <thead><tr>${headers}</tr></thead>
      <tbody>${rows || `<tr><td colspan="${EXPENSE_COLUMNS.length + 1}">No expenses</td></tr>`}</tbody>
    </table>`;
  return layout({
    email: opts.email,
    write: opts.write,
    page: "expenses",
    body,
    notice: opts.notice,
    script: chart.script ? CHART_SCRIPT : undefined,
    nonce: opts.nonce,
  });
}

export function newExpenseHtml(opts: {
  email: string;
  people: Named[];
  tags: Named[];
  draft: ExpenseDraft;
  alert: string;
}): string {
  const body = `<h2>Add expense</h2>
    <form method="post" action="/expenses">
      ${expenseFields(opts.draft, opts.people, opts.tags)}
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
  people: Named[];
  tags: Named[];
  personName: string;
  tagName: string;
  notice: string;
  alert: string;
}): string {
  const body = `<section class="section">
      <h2>Add person</h2>
      <form method="post" action="/people">
        <label for="person-name">Name</label>
        <input class="field" id="person-name" name="name" required value="${escapeHtml(opts.personName)}">
        ${control(`<button class="btn" type="submit">Add person</button>`)}
      </form>
      ${nameList(opts.people)}
    </section>
    <section class="section">
      <h2>Add tag</h2>
      <form method="post" action="/tags">
        <label for="tag-name">Name</label>
        <input class="field" id="tag-name" name="name" required pattern="[a-z0-9]+(-[a-z0-9]+)*" value="${escapeHtml(opts.tagName)}">
        <p>Lowercase kebab-case, such as kitchen or roof-repair.</p>
        ${control(`<button class="btn" type="submit">Add tag</button>`)}
      </form>
      ${nameList(opts.tags)}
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

function selectedOptions(rows: Named[], selected: string[]): string {
  const chosen = new Set(selected);
  return rows
    .map((row) => {
      const current = chosen.has(row.name) ? " selected" : "";
      return `<option value="${escapeHtml(row.name)}"${current}>${escapeHtml(row.name)}</option>`;
    })
    .join("");
}

function filterForm(filter: WebFilter, people: Named[], tags: Named[]): string {
  return `<form method="get" action="/reports">
      <label for="from">From</label>
      <input class="field" id="from" name="from" type="date" value="${escapeHtml(filter.from)}">
      <label for="to">To</label>
      <input class="field" id="to" name="to" type="date" value="${escapeHtml(filter.to)}">
      <label for="filter-person">Paid by</label>
      <select class="field" id="filter-person" name="person">
        <option value="">All</option>
        ${options(people, filter.person)}
      </select>
      <label for="filter-tag">Tags</label>
      <select class="field" id="filter-tag" name="tag" multiple>
        ${selectedOptions(tags, filter.tags)}
      </select>
      <p>Leave tags empty for every expense. Otherwise an expense must have every selected tag.</p>
      ${control(`<button class="btn" type="submit">Filter</button>`)}
    </form>`;
}

export function reportsHtml(opts: {
  email: string;
  write: boolean;
  people: Named[];
  tags: Named[];
  years: SummaryRow[];
  byTag: SummaryRow[];
  filter: WebFilter;
}): string {
  const years = opts.years
    .map((row) => {
      const label = /^\d{4}$/.test(row.key)
        ? `<a href="${escapeHtml(expensesHref({
            from: `${row.key}-01-01`,
            to: `${row.key}-12-31`,
            person: opts.filter.person,
            tags: opts.filter.tags,
          }))}">${escapeHtml(row.key)}</a>`
        : escapeHtml(row.key);
      return `<tr><td>${label}</td><td>${row.count}</td><td>${escapeHtml(formatEuros(row.amountCents))}</td></tr>`;
    })
    .join("");
  const tags = opts.byTag
    .map((row) => {
      const href = expensesHref({ ...opts.filter, tags: [row.key] });
      return `<tr><td><a href="${escapeHtml(href)}">${escapeHtml(row.key)}</a></td><td>${row.count}</td><td>${escapeHtml(formatEuros(row.amountCents))}</td></tr>`;
    })
    .join("");
  const body = `${filterForm(opts.filter, opts.people, opts.tags)}
    <p><a href="${escapeHtml(expensesHref(opts.filter))}">Show these expenses</a></p>
    ${summaryTable("Year", years)}
    ${summaryTable(
      "Tags",
      tags,
      "<p>Tag totals overlap. An expense with more than one tag is counted under each tag, so these totals are not a sum of the ledger.</p>",
      "No tagged expenses",
    )}`;
  return layout({
    email: opts.email,
    write: opts.write,
    page: "reports",
    body,
  });
}

function metadataTable(metadata: ExpenseRow["metadata"]): string {
  const keys = Object.keys(metadata).sort((a, b) => a.localeCompare(b));
  const rows = keys.length
    ? keys
        .map(
          (key) =>
            `<tr><td class="key">${escapeHtml(key)}</td><td>${escapeHtml(metadata[key] ?? "")}</td></tr>`,
        )
        .join("")
    : `<tr><td colspan="2">None</td></tr>`;
  return `<h2>Metadata</h2>
    <table class="data meta">
      <thead><tr><th>Key</th><th>Value</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

export function editHtml(opts: {
  email: string;
  expense: ExpenseRow;
  people: Named[];
  tags: Named[];
  alert: string;
}): string {
  const body = `<h2>${escapeHtml(opts.expense.name)}</h2>
    <form method="post" action="/expenses/${opts.expense.id}">
      ${expenseFields(opts.expense, opts.people, opts.tags)}
      ${control(`<button class="btn btn-primary" type="submit">Save</button>`)}
    </form>
    ${metadataTable(opts.expense.metadata)}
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
