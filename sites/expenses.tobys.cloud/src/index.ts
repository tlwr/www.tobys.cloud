import {
  authorizeUrl,
  clientAccess,
  getIdentity,
  hasPermission,
  logoutHandoff,
  handleCallback,
  originAllowed,
} from "@tobys/auth-client";
import { Hono, type Context } from "hono";
import { csrf } from "hono/csrf";
import { d1Ledger } from "./d1";
import type { Env } from "./env";
import { cleanExpenseName, cleanLabel, parseAmount, parseDate } from "./fields";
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

const NOTICES: Record<string, string> = {
  added: "Expense added.",
  saved: "Expense saved.",
  deleted: "Expense deleted.",
  category: "Category added.",
  person: "Person added.",
};

const EXPENSE_ERROR =
  "Date, name, amount, category, and person are required. Amount is euros, such as 1234.50.";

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
    category: "",
    person: "",
    settled: true,
  };
}

function postedExpense(body: Record<string, string>): { draft: ExpenseDraft; expense: ExpenseInput | null } {
  const spentOn = parseDate(body.date ?? "");
  const name = cleanExpenseName(body.name ?? "");
  const amountCents = parseAmount(body.amount ?? "");
  const category = cleanLabel(body.category ?? "") ?? "";
  const person = cleanLabel(body.person ?? "") ?? "";
  const settled = body.settled === "yes";
  const draft: ExpenseDraft = {
    spentOn: spentOn ?? body.date ?? "",
    name: name ?? (body.name ?? "").trim(),
    amountCents: amountCents ?? 0,
    amountText: body.amount ?? "",
    category,
    person,
    settled,
  };
  if (!spentOn || !name || amountCents === null || !category || !person) {
    return { draft, expense: null };
  }
  return {
    draft,
    expense: { spentOn, name, amountCents, category, person, settled },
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
    c.header("Cache-Control", "private, no-store");
    applySecurityHeaders(c, nonce);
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
    const [categories, people] = await Promise.all([ledger.listCategories(), ledger.listPeople()]);
    return c.html(
      newExpenseHtml({
        email: gate.email,
        categories,
        people,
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
    const [expenses, matchedYears, allYears] = await Promise.all([
      ledger.listExpenses({ ...filter, limit: LIST_LIMIT, offset: 0, sort }),
      ledger.summarize("year", filter),
      active ? ledger.summarize("year", {}) : Promise.resolve([] as SummaryRow[]),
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
      }),
    );
  });

  app.post("/expenses", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const ledger = resolve(c.env);
    const { draft, expense } = postedExpense(await formBody(c));
    if (!expense) {
      return renderNew(c, ledger, gate.email, EXPENSE_ERROR, draft);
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
    const [categories, people] = await Promise.all([ledger.listCategories(), ledger.listPeople()]);
    return c.html(
      adminHtml({
        email: gate.email,
        categories,
        people,
        categoryName: "",
        personName: "",
        notice: noticeOf(c),
        alert: "",
      }),
    );
  });

  app.post("/categories", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const ledger = resolve(c.env);
    const name = cleanLabel((await formBody(c)).name ?? "") ?? "";
    if (!name) {
      return renderAdmin(c, ledger, gate.email, "Category name is required.", "", "");
    }
    try {
      await ledger.addCategory(name);
    } catch (error) {
      const message = error instanceof LedgerError ? error.message : "Could not add that category.";
      return renderAdmin(c, ledger, gate.email, message, name, "");
    }
    return c.redirect("/admin?notice=category");
  });

  app.post("/people", async (c) => {
    const gate = await writer(c);
    if (gate instanceof Response) {
      return gate;
    }
    const ledger = resolve(c.env);
    const name = cleanLabel((await formBody(c)).name ?? "") ?? "";
    if (!name) {
      return renderAdmin(c, ledger, gate.email, "Person name is required.", "", "");
    }
    try {
      await ledger.addPerson(name);
    } catch (error) {
      const message = error instanceof LedgerError ? error.message : "Could not add that person.";
      return renderAdmin(c, ledger, gate.email, message, "", name);
    }
    return c.redirect("/admin?notice=person");
  });

  app.get("/categories", (c) => c.redirect("/reports"));

  app.get("/reports", async (c) => {
    const who = await viewer(c);
    const ledger = resolve(c.env);
    const { raw, filter } = queryFilter(c);
    const [categories, people, years, byCategory] = await Promise.all([
      ledger.listCategories(),
      ledger.listPeople(),
      ledger.summarize("year", filter),
      ledger.summarize("category", filter),
    ]);
    return c.html(
      reportsHtml({
        email: who.email,
        write: who.write,
        categories,
        people,
        years,
        byCategory,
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
    const [categories, people] = await Promise.all([ledger.listCategories(), ledger.listPeople()]);
    return c.html(editHtml({ email: gate.email, expense, categories, people, alert: "" }));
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
    const { draft, expense } = postedExpense(await formBody(c));
    if (!expense) {
      const [categories, people] = await Promise.all([ledger.listCategories(), ledger.listPeople()]);
      return c.html(
        editHtml({
          email: gate.email,
          expense: { ...existing, ...draft, id: expenseId },
          categories,
          people,
          alert: EXPENSE_ERROR,
        }),
        400,
      );
    }
    try {
      await ledger.updateExpense(expenseId, expense);
    } catch (error) {
      const message = error instanceof LedgerError ? error.message : "Could not save that expense.";
      const [categories, people] = await Promise.all([ledger.listCategories(), ledger.listPeople()]);
      return c.html(
        editHtml({
          email: gate.email,
          expense: { ...existing, ...expense, id: expenseId },
          categories,
          people,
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
  const category = c.req.query("category") ?? "";
  const person = c.req.query("person") ?? "";
  const raw = { from, to, category, person };
  return {
    raw,
    filter: {
      from: from || undefined,
      to: to || undefined,
      category: category || undefined,
      person: person || undefined,
    },
    active: Boolean(from || to || category || person),
  };
}

function totalCount(rows: SummaryRow[]): number {
  return rows.reduce((sum, row) => sum + row.count, 0);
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
  const [categories, people] = await Promise.all([ledger.listCategories(), ledger.listPeople()]);
  return c.html(newExpenseHtml({ email, categories, people, draft, alert }), 400);
}

async function renderAdmin(
  c: AppContext,
  ledger: Ledger,
  email: string,
  alert: string,
  categoryName: string,
  personName: string,
): Promise<Response> {
  const [categories, people] = await Promise.all([ledger.listCategories(), ledger.listPeople()]);
  return c.html(
    adminHtml({
      email,
      categories,
      people,
      categoryName,
      personName,
      notice: "",
      alert,
    }),
    400,
  );
}

const app = createApp((env) => d1Ledger(env.DB));

export default app;
