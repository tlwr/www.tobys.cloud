import { cleanExpenseName, cleanLabel, formatAmountInput, parseAmount, parseDate, parseSettled } from "./fields";
import { LedgerError, type ExpenseRow, type Ledger, type SummaryBy } from "./ledger";

export const MCP_RESOURCE = "https://expenses.tobys.cloud/mcp";

type Jwk = JsonWebKey & { kid?: string; alg?: string };

export type Caller = { email: string; write: boolean };

type ToolResult = { text: string; isError?: boolean };

export type McpEnv = { AUTH_ISSUER?: string };

const INSTRUCTIONS = [
  "This is the house expense ledger, in euros.",
  "Dates are the day a row was logged, not necessarily the day it was paid.",
  "amount is a euro string such as 1234.50. 1.234,50 is also accepted.",
  "category and person must already exist. Use list_categories and list_people, then add_category or add_person.",
  "settled is the overdracht flag and defaults to true.",
  "update_expense changes only the fields you send. Send id and category to recategorize a row.",
  "add_expense, update_expense, add_category, and add_person need the expenses:write scope. Reading needs expenses.",
].join(" ");

const READ_TOOLS = [
  {
    name: "list_expenses",
    description: "List expenses, newest first. Filter with from, to (YYYY-MM-DD), category, and person.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Inclusive start date, YYYY-MM-DD." },
        to: { type: "string", description: "Inclusive end date, YYYY-MM-DD." },
        category: { type: "string" },
        person: { type: "string", description: "Who paid." },
        limit: { type: "number", description: "1 to 100. Default 50." },
        offset: { type: "number" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, title: "List expenses" },
  },
  {
    name: "summarize_expenses",
    description: "Totals grouped by year, category, or person.",
    inputSchema: {
      type: "object",
      properties: {
        by: { type: "string", enum: ["year", "category", "person"] },
        from: { type: "string" },
        to: { type: "string" },
      },
      required: ["by"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, title: "Summarize expenses" },
  },
  {
    name: "get_expense",
    description: "Read one expense by id.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "number" } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, title: "Get expense" },
  },
  {
    name: "list_categories",
    description: "List categories a new expense can use.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, title: "List categories" },
  },
  {
    name: "list_people",
    description: "List people who can be recorded as having paid.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, title: "List people" },
  },
];

const WRITE_TOOLS = [
  {
    name: "add_expense",
    description: "Add one expense. Category and person must already exist.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        amount: { type: "string", description: "Euros, such as 1234.50 or 1.234,50." },
        date: { type: "string", description: "YYYY-MM-DD. The day the expense is logged." },
        category: { type: "string" },
        person: { type: "string" },
        settled: { type: "boolean", description: "Overdracht. Defaults to true." },
      },
      required: ["name", "amount", "date", "category", "person"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, title: "Add expense" },
  },
  {
    name: "update_expense",
    description:
      "Change one expense. Send id and only the fields to change. Category and person must already exist.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "number" },
        name: { type: "string" },
        amount: { type: "string", description: "Euros, such as 1234.50 or 1.234,50." },
        date: { type: "string", description: "YYYY-MM-DD. The day the expense is logged." },
        category: { type: "string" },
        person: { type: "string" },
        settled: { type: "boolean", description: "Overdracht." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, title: "Update expense" },
  },
  {
    name: "add_category",
    description: "Add a category. Matching names are case-insensitive.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, title: "Add category" },
  },
  {
    name: "add_person",
    description: "Add a person who can pay an expense.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, title: "Add person" },
  },
];

const TOOLS = [...READ_TOOLS, ...WRITE_TOOLS];
const WRITE_NAMES = new Set(WRITE_TOOLS.map((tool) => tool.name));

function b64urlDecode(value: string): Uint8Array | null {
  try {
    const pad = "=".repeat((4 - (value.length % 4)) % 4);
    const b64 = value.replace(/-/g, "+").replace(/_/g, "/") + pad;
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function expenseJson(row: ExpenseRow): Record<string, unknown> {
  return {
    id: row.id,
    date: row.spentOn,
    name: row.name,
    amount: formatAmountInput(row.amountCents),
    amount_cents: row.amountCents,
    category: row.category,
    person: row.person,
    settled: row.settled,
  };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function whole(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function fail(message: string): ToolResult {
  return { text: message, isError: true };
}

function isFailure(value: ToolResult | object): value is ToolResult {
  return "text" in value;
}

async function readFilter(args: Record<string, unknown>): Promise<{ from?: string; to?: string; category?: string; person?: string } | ToolResult> {
  const from = text(args.from);
  const to = text(args.to);
  if (from && !parseDate(from)) {
    return fail("from must be YYYY-MM-DD.");
  }
  if (to && !parseDate(to)) {
    return fail("to must be YYYY-MM-DD.");
  }
  return { from, to, category: text(args.category), person: text(args.person) };
}

export async function callTool(
  ledger: Ledger,
  caller: Caller,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  if (WRITE_NAMES.has(name) && !caller.write) {
    return fail("This account can read the ledger. Changing rows needs expenses:write.");
  }
  try {
    if (name === "list_categories") {
      return { text: JSON.stringify(await ledger.listCategories()) };
    }
    if (name === "list_people") {
      return { text: JSON.stringify(await ledger.listPeople()) };
    }
    if (name === "get_expense") {
      const id = whole(args.id);
      if (!id || id < 1) {
        return fail("id must be a positive integer.");
      }
      const row = await ledger.getExpense(id);
      return row ? { text: JSON.stringify(expenseJson(row)) } : fail("Expense not found.");
    }
    if (name === "list_expenses") {
      const filter = await readFilter(args);
      if (isFailure(filter)) {
        return filter;
      }
      const limit = Math.min(100, Math.max(1, whole(args.limit) ?? 50));
      const offset = Math.max(0, whole(args.offset) ?? 0);
      const rows = await ledger.listExpenses({ ...filter, limit, offset });
      return { text: JSON.stringify(rows.map(expenseJson)) };
    }
    if (name === "summarize_expenses") {
      const by = text(args.by);
      if (by !== "year" && by !== "category" && by !== "person") {
        return fail("by must be year, category, or person.");
      }
      const filter = await readFilter(args);
      if (isFailure(filter)) {
        return filter;
      }
      const rows = await ledger.summarize(by as SummaryBy, filter);
      return {
        text: JSON.stringify(
          rows.map((row) => ({
            key: row.key,
            count: row.count,
            amount: formatAmountInput(row.amountCents),
            amount_cents: row.amountCents,
          })),
        ),
      };
    }
    if (name === "add_category") {
      const label = cleanLabel(text(args.name) ?? "");
      if (!label) {
        return fail("name is required.");
      }
      return { text: JSON.stringify(await ledger.addCategory(label)) };
    }
    if (name === "add_person") {
      const label = cleanLabel(text(args.name) ?? "");
      if (!label) {
        return fail("name is required.");
      }
      return { text: JSON.stringify(await ledger.addPerson(label)) };
    }
    if (name === "add_expense") {
      const expenseName = cleanExpenseName(text(args.name) ?? "");
      const amount = parseAmount(typeof args.amount === "string" ? args.amount : "");
      const date = parseDate(text(args.date) ?? "");
      const category = cleanLabel(text(args.category) ?? "");
      const person = cleanLabel(text(args.person) ?? "");
      const settled = parseSettled(args.settled);
      if (!expenseName || amount === null || !date || !category || !person || settled === null) {
        return fail("name, amount, date (YYYY-MM-DD), category, and person are required. amount is euros, such as 1234.50.");
      }
      const saved = await ledger.addExpense({
        name: expenseName,
        amountCents: amount,
        spentOn: date,
        category,
        person,
        settled,
      });
      return { text: JSON.stringify(expenseJson(saved)) };
    }
    if (name === "update_expense") {
      const id = whole(args.id);
      if (!id || id < 1) {
        return fail("id must be a positive integer.");
      }
      const existing = await ledger.getExpense(id);
      if (!existing) {
        return fail("Expense not found.");
      }
      const next = {
        name: existing.name,
        amountCents: existing.amountCents,
        spentOn: existing.spentOn,
        category: existing.category,
        person: existing.person,
        settled: existing.settled,
      };
      let changed = false;
      if ("name" in args) {
        const expenseName = cleanExpenseName(text(args.name) ?? "");
        if (!expenseName) {
          return fail("name is empty.");
        }
        next.name = expenseName;
        changed = true;
      }
      if ("amount" in args) {
        const amount = parseAmount(typeof args.amount === "string" ? args.amount : "");
        if (amount === null) {
          return fail("amount is euros, such as 1234.50.");
        }
        next.amountCents = amount;
        changed = true;
      }
      if ("date" in args) {
        const date = parseDate(text(args.date) ?? "");
        if (!date) {
          return fail("date must be YYYY-MM-DD.");
        }
        next.spentOn = date;
        changed = true;
      }
      if ("category" in args) {
        const category = cleanLabel(text(args.category) ?? "");
        if (!category) {
          return fail("category is empty.");
        }
        next.category = category;
        changed = true;
      }
      if ("person" in args) {
        const person = cleanLabel(text(args.person) ?? "");
        if (!person) {
          return fail("person is empty.");
        }
        next.person = person;
        changed = true;
      }
      if ("settled" in args) {
        if (args.settled === undefined || args.settled === null || args.settled === "") {
          return fail("settled must be true or false.");
        }
        const settled = parseSettled(args.settled);
        if (settled === null) {
          return fail("settled must be true or false.");
        }
        next.settled = settled;
        changed = true;
      }
      if (!changed) {
        return fail("Send a field to change, such as category.");
      }
      const saved = await ledger.updateExpense(id, next);
      return { text: JSON.stringify(expenseJson(saved)) };
    }
    return fail("Unknown tool.");
  } catch (error) {
    if (error instanceof LedgerError) {
      return fail(error.message);
    }
    return fail("The ledger could not complete that request.");
  }
}

export function protectedResourceMetadata(): Record<string, unknown> {
  return {
    resource: MCP_RESOURCE,
    authorization_servers: ["https://auth.tobys.cloud"],
    scopes_supported: ["openid", "email", "expenses"],
    bearer_methods_supported: ["header"],
    resource_documentation: "https://expenses.tobys.cloud/",
  };
}

function wwwAuthenticate(): string {
  return `Bearer resource_metadata="${MCP_RESOURCE.replace(/\/mcp$/, "")}/.well-known/oauth-protected-resource", scope="expenses"`;
}

async function signingKeys(issuer: string): Promise<Jwk[]> {
  const response = await fetch(`${issuer.replace(/\/$/, "")}/oauth/jwks`);
  if (!response.ok) {
    return [];
  }
  const body = (await response.json()) as { keys?: Jwk[] };
  return Array.isArray(body.keys) ? body.keys : [];
}

async function verifyAccessToken(token: string, jwk: Jwk, issuer: string): Promise<Caller | null> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  let header: { alg?: string };
  try {
    const raw = b64urlDecode(parts[0]);
    if (!raw) {
      return null;
    }
    header = JSON.parse(new TextDecoder().decode(raw)) as { alg?: string };
  } catch {
    return null;
  }
  if (header.alg !== "RS256") {
    return null;
  }
  const signature = b64urlDecode(parts[2]);
  if (!signature) {
    return null;
  }
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    signature,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) {
    return null;
  }
  let claims: Record<string, unknown>;
  try {
    const raw = b64urlDecode(parts[1]);
    if (!raw) {
      return null;
    }
    claims = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const scope = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
  const exp = typeof claims.exp === "number" ? claims.exp : 0;
  if (
    claims.iss !== issuer ||
    claims.aud !== MCP_RESOURCE ||
    !scope.includes("expenses") ||
    exp <= Math.floor(Date.now() / 1000) ||
    typeof claims.email !== "string"
  ) {
    return null;
  }
  return { email: claims.email, write: scope.includes("expenses:write") };
}

function rpcResult(id: unknown, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, result });
}

function toolText(result: ToolResult): unknown {
  return {
    content: [{ type: "text", text: result.text }],
    ...(result.isError ? { isError: true } : {}),
  };
}

export async function handleMcp(request: Request, env: McpEnv, ledger: Ledger): Promise<Response> {
  const header = request.headers.get("authorization") ?? "";
  if (!header.toLowerCase().startsWith("bearer ")) {
    return new Response("Unauthorized", {
      status: 401,
      headers: { "www-authenticate": wwwAuthenticate(), "cache-control": "no-store" },
    });
  }
  const issuer = (env.AUTH_ISSUER || "https://auth.tobys.cloud").replace(/\/$/, "");
  let caller: Caller | null = null;
  for (const key of await signingKeys(issuer)) {
    caller = await verifyAccessToken(header.slice(7).trim(), key, issuer);
    if (caller) {
      break;
    }
  }
  if (!caller) {
    return new Response("Unauthorized", {
      status: 401,
      headers: { "www-authenticate": wwwAuthenticate(), "cache-control": "no-store" },
    });
  }
  let message: { jsonrpc?: string; id?: unknown; method?: string; params?: unknown };
  try {
    message = (await request.json()) as typeof message;
  } catch {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      { status: 400 },
    );
  }
  const id = message.id ?? null;
  const params = (message.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
  if (message.method === "initialize") {
    return rpcResult(id, {
      protocolVersion: "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "expenses", version: "1.0" },
      instructions: INSTRUCTIONS,
    });
  }
  if (message.method === "notifications/initialized" || message.method === "ping") {
    if (message.id === undefined) {
      return new Response(null, { status: 202 });
    }
    return rpcResult(id, {});
  }
  if (message.method === "tools/list") {
    return rpcResult(id, { tools: TOOLS });
  }
  if (message.method === "tools/call") {
    const result = await callTool(ledger, caller, params.name ?? "", params.arguments ?? {});
    return rpcResult(id, toolText(result));
  }
  if (message.id === undefined) {
    return new Response(null, { status: 202 });
  }
  return Response.json({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: "Method not found" },
  });
}
