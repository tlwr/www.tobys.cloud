import {
  authorizeUrl,
  clientAccess,
  getIdentity,
  hasPermission,
  logoutHandoff,
  handleCallback,
  originAllowed,
} from "@tobys/auth-client";
import { servePwaAsset } from "@tobys/ui";
import { Hono, type Context } from "hono";
import { csrf } from "hono/csrf";
import { d1Ledger } from "./d1";
import type { Env } from "./env";
import { TAGS_ERROR, TAG_ERROR, cleanExpenseName, cleanLabel, parseAmount, parseDate, parseTag } from "./fields";
import { applySecurityHeaders } from "./headers";
import {
  adminHtml,
  editHtml,
  expensesHtml,
  newExpenseHtml,
  reportsHtml,
  type ExpenseDraft,
  type WebFilter,
} from "./html";
import {
  LedgerError,
  parseExpenseSort,
  type ExpenseFilter,
  type ExpenseInput,
  type ExpenseSort,
  type Ledger,
  type SummaryRow,
} from "./ledger";
import { handleMcp, protectedResourceMetadata } from "./mcp";
import { PWA_ASSETS } from "./pwa-assets";
import { bucketSeries } from "./series";

const NOTICES: Record<string, string> = {
  added: "Expense added.",
  saved: "Expense saved.",
  deleted: "Expense deleted.",
  person: "Person added.",
  tag: "Tag added.",
};

const EXPENSE_ERROR = "Date, name, amount, and person are required. Amount is euros, such as 1234.50.";

const LIST_LIMIT = 500;

/** Positive integer route id. A bad value 404s before D1 sees NaN. */
function expenseRouteId(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) {
    return null;
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) {
    return null;
  }
  return id;
}

function today(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" });
}

function blankExpense(): ExpenseDraft {
  return {
    spentOn: today(),
    name: "",
    amountCents: 0,
    amountText: "",
    person: "",
    settled: true,
    tags: [],
  };
}

type FormValue = string | string[];

function field(body: Record<string, FormValue>, key: string): string {
  const value = body[key];
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.find((item) => typeof item === "string") ?? "";
  }
  return "";
}

function fieldAll(body: Record<string, FormValue>, key: string): string[] {
  const value = body[key];
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  return [];
}

function postedTags(rawTags: string[]): { tags: string[]; error: string } {
  const tags: string[] = [];
  for (const raw of rawTags) {
    const tag = parseTag(raw);
    if (!tag) {
      return { tags, error: TAGS_ERROR };
    }
    if (!tags.includes(tag)) {
      tags.push(tag);
    }
  }
  tags.sort((a, b) => a.localeCompare(b));
  return { tags, error: "" };
}

function postedExpense(body: Record<string, FormValue>): { draft: ExpenseDraft; expense: ExpenseInput | null; error: string } {
  const date = field(body, "date");
  const rawName = field(body, "name");
  const amountText = field(body, "amount");
  const spentOn = parseDate(date);
  const name = cleanExpenseName(rawName);
  const amountCents = parseAmount(amountText);
  const person = cleanLabel(field(body, "person")) ?? "";
  const settled = field(body, "settled") === "yes";
  const parsedTags = postedTags(fieldAll(body, "tag"));
  const draft: ExpenseDraft = {
    spentOn: spentOn ?? date,
    name: name ?? rawName.trim(),
    amountCents: amountCents ?? 0,
    amountText,
    person,
    settled,
    tags: parsedTags.tags,
  };
  if (!spentOn || !name || amountCents === null || !person) {
    return { draft, expense: null, error: EXPENSE_ERROR };
  }
  if (parsedTags.error) {
    return { draft, expense: null, error: parsedTags.error };
  }
  return {
    draft,
    expense: { spentOn, name, amountCents, person, settled, tags: parsedTags.tags },
    error: "",
  };
}

type AppEnv = { Bindings: Env; Variables: { cspNonce: string } };
type AppContext = Context<AppEnv>;

export function createApp(resolve: (env: Env) => Ledger) {
  const app = new Hono<AppEnv>();
  const csrfCheck = csrf({
    origin: (origin, c) =>
      originAllowed("expenses", origin, new URL(c.req.url).origin),
  });

  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (path === "/mcp" || path === "/health" || path.startsWith("/.well-known/")) {
      await next();
      return;
    }
    return csrfCheck(c, next);
  });
  app.use("*", async (c, next) => {
    const nonce = crypto.randomUUID().replace(/-/g, "");
    c.set("cspNonce", nonce);
    await next();
    if (!(c.req.path in PWA_ASSETS)) {
      c.header("Cache-Control", "private, no-store");
    }
    applySecurityHeaders(c, nonce);
  });
  app.use("*", async (c, next) => {
    const asset = servePwaAsset(c.req.path, c.req.method, PWA_ASSETS);
    if (asset) {
      return asset;
    }
    await next();
  });

  app.get("/health", (c) => c.text("healthy"));

  app.get("/.well-known/oauth-protected-resource", (c) => c.json(protectedResourceMetadata()));
  app.get("/.well-known/oauth-protected-resource/mcp", (c) => c.json(protectedResourceMetadata()));

  // Streamable HTTP clients GET this path for server events. The answer is 405.
  // A redirect to login aborts the connection, which Executor reports as cancelled.
  app.use("/mcp", async (c, next) => {
    if (c.req.method !== "POST") {
      c.header("Allow", "POST");
      return c.text("Method not allowed", 405);
    }
    await next();
  });
  app.post("/mcp", (c) => handleMcp(c.req.raw, c.env, resolve(c.env)));

  app.get("/auth/callback", (c) => handleCallback(c, "expenses"));

  app.use("*", async (c, next) => {
    const id = await getIdentity(c, "expenses");
    if (!id || !clientAccess(id.perms, "expenses")) {
      if (id) {
        return c.text("Forbidden", 403);
      }
      const nextPath = new URL(c.req.url).pathname + new URL(c.req.url).search;
      return c.redirect(authorizeUrl(c, "expenses", nextPath));
    }
    await next();
  });

  app.post("/logout", (c) => logoutHandoff(c, "expenses", "/"));

  app.get("/", (c) => {
    const url = new URL(c.req.url);
    return c.redirect(`/expenses${url.search}`);
  });

  app.get("/expenses/new", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const ledger = resolve(c.env);
    const [people, tags] = await Promise.all([ledger.listPeople(), ledger.listTags()]);
    return c.html(
      newExpenseHtml({
        email: gate.email,
        people,
        tags,
        draft: blankExpense(),
        alert: "",
      }),
    );
  });

  app.get("/expenses", async (c) => {
    const who = await viewer(c);
    const ledger = resolve(c.env);
    const { raw, filter, active } = queryFilter(c);
    const sort = querySort(c);
    const [expenses, matchedYears, allYears, days] = await Promise.all([
      ledger.listExpenses({ ...filter, limit: LIST_LIMIT, offset: 0, sort }),
      ledger.summarize("year", filter),
      active ? ledger.summarize("year", {}) : Promise.resolve([] as SummaryRow[]),
      ledger.series(filter),
    ]);
    const matched = totalCount(matchedYears);
    return c.html(
      expensesHtml({
        email: who.email,
        write: who.write,
        expenses,
        shown: expenses.length,
        matched,
        all: active ? totalCount(allYears) : matched,
        cents: expenses.reduce((sum, row) => sum + row.amountCents, 0),
        filtered: active,
        filter: raw,
        sort,
        notice: noticeOf(c),
        series: bucketSeries(days, { from: filter.from, to: filter.to }),
        nonce: c.get("cspNonce"),
      }),
    );
  });

  app.post("/expenses", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const ledger = resolve(c.env);
    const { draft, expense, error } = postedExpense(await expenseForm(c));
    if (!expense) {
      return renderNew(c, ledger, gate.email, error, draft);
    }
    try {
      await ledger.addExpense(expense);
    } catch (error) {
      const message = error instanceof LedgerError ? error.message : "Could not add that expense.";
      return renderNew(c, ledger, gate.email, message, draft);
    }
    return c.redirect("/expenses?notice=added");
  });

  app.get("/admin", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const ledger = resolve(c.env);
    const [people, tags] = await Promise.all([ledger.listPeople(), ledger.listTags()]);
    return c.html(
      adminHtml({
        email: gate.email,
        people,
        tags,
        personName: "",
        tagName: "",
        notice: noticeOf(c),
        alert: "",
      }),
    );
  });

  app.post("/people", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const ledger = resolve(c.env);
    const name = cleanLabel((await formBody(c)).name ?? "") ?? "";
    if (!name) {
      return renderAdmin(c, ledger, gate.email, "Person name is required.", name, "");
    }
    try {
      await ledger.addPerson(name);
    } catch (error) {
      const message = error instanceof LedgerError ? error.message : "Could not add that person.";
      return renderAdmin(c, ledger, gate.email, message, name, "");
    }
    return c.redirect("/admin?notice=person");
  });

  app.post("/tags", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const ledger = resolve(c.env);
    const raw = ((await formBody(c)).name ?? "").trim();
    const name = parseTag(raw);
    if (!name) {
      return renderAdmin(c, ledger, gate.email, TAG_ERROR, "", raw);
    }
    try {
      await ledger.addTag(name);
    } catch (error) {
      const message = error instanceof LedgerError ? error.message : "Could not add that tag.";
      return renderAdmin(c, ledger, gate.email, message, "", name);
    }
    return c.redirect("/admin?notice=tag");
  });

  app.get("/categories", (c) => c.redirect("/reports"));

  app.get("/reports", async (c) => {
    const who = await viewer(c);
    const ledger = resolve(c.env);
    const { raw, filter } = queryFilter(c);
    const [people, tags, years, byTag] = await Promise.all([
      ledger.listPeople(),
      ledger.listTags(),
      ledger.summarize("year", filter),
      ledger.summarize("tag", filter),
    ]);
    return c.html(
      reportsHtml({
        email: who.email,
        write: who.write,
        people,
        tags,
        years,
        byTag,
        filter: raw,
      }),
    );
  });

  app.get("/expenses/:id", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const expenseId = expenseRouteId(c.req.param("id"));
    if (expenseId === null) {
      return c.text("Not found", 404);
    }
    const ledger = resolve(c.env);
    const expense = await ledger.getExpense(expenseId);
    if (!expense) {
      return c.text("Not found", 404);
    }
    const [people, tags] = await Promise.all([ledger.listPeople(), ledger.listTags()]);
    return c.html(editHtml({ email: gate.email, expense, people, tags, alert: "" }));
  });

  app.post("/expenses/:id", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const expenseId = expenseRouteId(c.req.param("id"));
    if (expenseId === null) {
      return c.text("Not found", 404);
    }
    const ledger = resolve(c.env);
    const existing = await ledger.getExpense(expenseId);
    if (!existing) {
      return c.text("Not found", 404);
    }
    const { draft, expense, error } = postedExpense(await expenseForm(c));
    if (!expense) {
      const [people, tags] = await Promise.all([ledger.listPeople(), ledger.listTags()]);
      return c.html(
        editHtml({
          email: gate.email,
          expense: { ...existing, ...draft, id: expenseId },
          people,
          tags,
          alert: error,
        }),
        400,
      );
    }
    try {
      await ledger.updateExpense(expenseId, expense);
    } catch (error) {
      const message = error instanceof LedgerError ? error.message : "Could not save that expense.";
      const [people, tags] = await Promise.all([ledger.listPeople(), ledger.listTags()]);
      return c.html(
        editHtml({
          email: gate.email,
          expense: { ...existing, ...expense, id: expenseId },
          people,
          tags,
          alert: message,
        }),
        400,
      );
    }
    return c.redirect("/expenses?notice=saved");
  });

  app.post("/expenses/:id/delete", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const expenseId = expenseRouteId(c.req.param("id"));
    if (expenseId === null) {
      return c.text("Not found", 404);
    }
    try {
      await resolve(c.env).deleteExpense(expenseId);
    } catch (error) {
      if (error instanceof LedgerError && error.code === "not_found") {
        return c.text("Not found", 404);
      }
      throw error;
    }
    return c.redirect("/expenses?notice=deleted");
  });

  return app;
}

async function viewer(c: AppContext): Promise<{ email: string; write: boolean }> {
  const id = await getIdentity(c, "expenses");
  return { email: id?.sub ?? "", write: hasPermission(id, "expenses:write") };
}

async function writer(c: AppContext): Promise<{ email: string } | Response> {
  const id = await getIdentity(c, "expenses");
  if (!hasPermission(id, "expenses:write")) {
    return c.text("Forbidden", 403);
  }
  return { email: id?.sub ?? "" };
}

function noticeOf(c: AppContext): string {
  return NOTICES[c.req.query("notice") ?? ""] ?? "";
}

function querySort(c: AppContext): ExpenseSort | undefined {
  return parseExpenseSort(c.req.query("sort") ?? "", c.req.query("order") ?? "");
}

function queryFilter(c: AppContext): { raw: WebFilter; filter: ExpenseFilter; active: boolean } {
  const from = parseDate(c.req.query("from") ?? "") ?? "";
  const to = parseDate(c.req.query("to") ?? "") ?? "";
  const person = c.req.query("person") ?? "";
  const tags = queryTags(c.req.queries("tag") ?? []);
  const raw = { from, to, person, tags };
  return {
    raw,
    filter: {
      from: from || undefined,
      to: to || undefined,
      person: person || undefined,
      tags: tags.length > 0 ? tags : undefined,
    },
    active: Boolean(from || to || person || tags.length > 0),
  };
}

function queryTags(values: string[]): string[] {
  const tags: string[] = [];
  for (const value of values) {
    const tag = parseTag(value);
    if (tag && !tags.includes(tag)) {
      tags.push(tag);
    }
  }
  tags.sort((a, b) => a.localeCompare(b));
  return tags;
}

function totalCount(rows: SummaryRow[]): number {
  return rows.reduce((sum, row) => sum + row.count, 0);
}

async function expenseForm(c: AppContext): Promise<Record<string, FormValue>> {
  const body = await c.req.parseBody({ all: true });
  const out: Record<string, FormValue> = {};
  for (const [key, value] of Object.entries(body)) {
    const strings = (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === "string");
    if (strings.length === 1) {
      out[key] = strings[0];
    } else if (strings.length > 1) {
      out[key] = strings;
    }
  }
  return out;
}

async function formBody(c: { req: { parseBody: () => Promise<Record<string, unknown>> } }): Promise<Record<string, string>> {
  const body = await c.req.parseBody();
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) {
    if (typeof value === "string") {
      out[key] = value;
    }
  }
  return out;
}

async function renderNew(
  c: AppContext,
  ledger: Ledger,
  email: string,
  alert: string,
  draft: ExpenseDraft,
): Promise<Response> {
  const [people, tags] = await Promise.all([ledger.listPeople(), ledger.listTags()]);
  return c.html(newExpenseHtml({ email, people, tags, draft, alert }), 400);
}

async function renderAdmin(
  c: AppContext,
  ledger: Ledger,
  email: string,
  alert: string,
  personName: string,
  tagName: string,
): Promise<Response> {
  const [people, tags] = await Promise.all([ledger.listPeople(), ledger.listTags()]);
  return c.html(
    adminHtml({
      email,
      people,
      tags,
      personName,
      tagName,
      notice: "",
      alert,
    }),
    400,
  );
}

const app = createApp((env) => d1Ledger(env.DB));

export default app;
