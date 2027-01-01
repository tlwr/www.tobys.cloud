import { issuePayload, SESSION_TTL_SEC, signAuthToken } from "@tobys/auth-client";
import { describe, expect, it } from "vitest";
import { createApp } from "./index";
import type { Env } from "./env";
import { memoryLedger } from "./memory";
import type { Ledger } from "./ledger";

const SECRET = "test-secret";

function appFor(ledger: Ledger) {
  return createApp(() => ledger);
}

async function cookie(perms: string[]): Promise<string> {
  const token = await signAuthToken(
    SECRET,
    issuePayload("toby@toby.codes", "expenses", perms, "session", SESSION_TTL_SEC),
  );
  return `auth_session=${encodeURIComponent(token)}`;
}

function env(): Env {
  return { AUTH_JWT_SECRET: SECRET, AUTH_ISSUER: "https://auth.tobys.cloud", DB: {} as D1Database };
}

async function seedReaderLedger(): Promise<Ledger> {
  const ledger = memoryLedger();
  await ledger.addPerson("Toby");
  await ledger.addPerson("Fleur");
  await ledger.addExpense({
    spentOn: "2026-01-06",
    name: "Paint",
    amountCents: 1995,
    person: "Toby",
    settled: true,
    tags: [],
  });
  await ledger.addExpense({
    spentOn: "2026-01-01",
    name: "Brush",
    amountCents: 100,
    person: "Toby",
    settled: true,
    tags: [],
  });
  await ledger.addExpense({
    spentOn: "2026-02-01",
    name: "Seeds",
    amountCents: 500,
    person: "Fleur",
    settled: true,
    tags: [],
  });
  return ledger;
}

describe("expenses site", () => {
  it("serves health and the MCP metadata without a session", async () => {
    const app = appFor(memoryLedger());
    expect(await (await app.request("/health", {}, env())).text()).toBe("healthy");
    const metadata = await app.request("/.well-known/oauth-protected-resource", {}, env());
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toMatchObject({
      resource: "https://expenses.tobys.cloud/mcp",
    });
    const home = await app.request("/", {}, env());
    expect(home.status).toBe(302);
    expect(home.headers.get("location")).toContain("auth.tobys.cloud/authorize");
    expect(home.headers.get("cache-control")).toBe("private, no-store");
  });

  it("lets a reader see recent expenses and the reports, and refuses writes", async () => {
    const ledger = await seedReaderLedger();
    const app = appFor(ledger);
    const headers = { Cookie: await cookie(["expenses:read"]), Origin: "http://localhost" };
    const root = await app.request("http://localhost/?notice=saved", { headers }, env());
    expect(root.status).toBe(302);
    expect(root.headers.get("location")).toBe("/expenses?notice=saved");

    const page = await app.request("http://localhost/expenses", { headers }, env());
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('class="wrap"');
    expect(html).toContain("text-transform: uppercase");
    expect(html).toContain("table.data tbody tr:hover td");
    expect(html).toContain("background: var(--accent)");
    expect(html).toContain("3 expenses, €25.95.");
    expect(html.indexOf("Seeds")).toBeLessThan(html.indexOf("Paint"));
    expect(html.indexOf("Paint")).toBeLessThan(html.indexOf("Brush"));
    expect(html).toContain("€19.95");
    expect(html).not.toContain(">Edit<");
    expect(html).not.toMatch(/href="\/expenses\/\d+"/);
    expect(html).not.toContain(">Category<");
    expect(html).not.toContain("Add category");
    expect(html.indexOf(">Name<")).toBeLessThan(html.indexOf(">Tags<"));
    expect(html.indexOf(">Tags<")).toBeLessThan(html.indexOf(">Paid by<"));
    expect(html).toContain("max-width: 48ch");
    expect(html).toContain("text-overflow: ellipsis");
    expect(html).toContain("user-select: none");
    expect(html).toContain(
      '<span class="name"><span class="clip" aria-hidden="true">Paint</span><span class="full">Paint</span></span>',
    );
    expect(html).not.toContain('title="Paint"');
    expect(html.indexOf(">Overdracht<")).toBeLessThan(html.indexOf(">Amount<"));
    expect(html).toContain("<th>Tags</th>");
    expect(html).not.toContain("sort=tag");
    expect(html).toContain('sort=name&amp;order=asc');
    expect(html).toContain('aria-sort="none"');
    expect(html).not.toContain("NaN");
    expect(html).toContain("<title>Expenses</title>");
    expect(html).toContain('<h1 class="title">Expenses</h1>');
    expect(html).not.toContain("<h2>Year</h2>");
    expect(html).not.toContain("Add expense");
    expect(html).not.toContain('href="/expenses/new"');
    expect(html).not.toContain('href="/categories"');
    expect(html).not.toContain('action="/reports"');

    const filtered = await app.request("http://localhost/expenses?person=Toby", { headers }, env());
    const filteredHtml = await filtered.text();
    expect(filteredHtml).toContain("Showing 2 of 3 expenses, €20.95.");
    expect(filteredHtml).toContain("Paid by Toby");
    expect(filteredHtml).toContain("Paint");
    expect(filteredHtml).not.toContain("Seeds");
    expect(filteredHtml).not.toContain("NaN");

    const byName = await app.request("http://localhost/expenses?sort=name&order=asc", { headers }, env());
    const byNameHtml = await byName.text();
    expect(byNameHtml.indexOf("Brush")).toBeLessThan(byNameHtml.indexOf("Paint"));
    expect(byNameHtml.indexOf("Paint")).toBeLessThan(byNameHtml.indexOf("Seeds"));
    expect(byNameHtml).toContain('aria-sort="ascending"');
    expect(byNameHtml).toContain('sort=name&amp;order=desc');
    const byNameDesc = await app.request("http://localhost/expenses?sort=name&order=desc", { headers }, env());
    const byNameDescHtml = await byNameDesc.text();
    expect(byNameDescHtml.indexOf("Seeds")).toBeLessThan(byNameDescHtml.indexOf("Paint"));
    expect(byNameDescHtml.indexOf("Paint")).toBeLessThan(byNameDescHtml.indexOf("Brush"));
    expect(byNameDescHtml).toContain('<th aria-sort="descending"><a href="/expenses">Name');
    const byAmount = await app.request("http://localhost/expenses?sort=amount&order=asc", { headers }, env());
    const byAmountHtml = await byAmount.text();
    expect(byAmountHtml.indexOf("Brush")).toBeLessThan(byAmountHtml.indexOf("Seeds"));
    expect(byAmountHtml.indexOf("Seeds")).toBeLessThan(byAmountHtml.indexOf("Paint"));
    const filteredSort = await app.request("http://localhost/expenses?person=Toby&sort=name&order=asc", { headers }, env());
    const filteredSortHtml = await filteredSort.text();
    expect(filteredSortHtml.indexOf("Brush")).toBeLessThan(filteredSortHtml.indexOf("Paint"));
    expect(filteredSortHtml).not.toContain("Seeds");
    expect(filteredSortHtml).toContain("person=Toby");
    expect(filteredSortHtml).toContain("order=desc");
    const ignored = await app.request("http://localhost/expenses?sort=id&order=sideways", { headers }, env());
    const ignoredHtml = await ignored.text();
    expect(ignoredHtml.indexOf("Seeds")).toBeLessThan(ignoredHtml.indexOf("Paint"));
    expect(ignoredHtml.indexOf("Paint")).toBeLessThan(ignoredHtml.indexOf("Brush"));

    const gone = await app.request("http://localhost/categories", { headers }, env());
    expect(gone.status).toBe(302);
    expect(gone.headers.get("location")).toBe("/reports");

    const reportsAll = await app.request("http://localhost/reports", { headers }, env());
    const reportsAllHtml = await reportsAll.text();
    expect(reportsAllHtml).not.toContain("<h2>Category</h2>");
    expect(reportsAllHtml).not.toContain("category=");
    expect(reportsAllHtml).toContain("€25.95");
    expect(reportsAllHtml).toContain('class="control"');
    expect(reportsAllHtml).toContain("<title>Expenses</title>");
    expect(reportsAllHtml).toContain("<h2>Year</h2>");
    expect(reportsAllHtml).toContain("<h2>Tags</h2>");
    expect(reportsAllHtml).toContain("No tagged expenses");
    expect(reportsAllHtml).toContain("Tag totals overlap");
    expect(reportsAllHtml).toContain('name="tag"');
    expect(reportsAllHtml).not.toContain('class="series"');

    const reports = await app.request("http://localhost/reports?person=Toby", { headers }, env());
    const reportHtml = await reports.text();
    expect(reportHtml).toContain("<h2>Year</h2>");
    expect(reportHtml).toContain("€20.95");
    expect(reportHtml).not.toContain("€25.95");
    expect(reportHtml).not.toContain("NaN");
    expect(reportHtml).toContain('action="/reports"');
    expect(reportHtml).toContain("Show these expenses");
    expect(reportHtml).toContain("from=2026-01-01");
    expect(reportHtml).toContain("/expenses?person=Toby");

    expect((await app.request("http://localhost/expenses/new", { headers }, env())).status).toBe(403);
    expect((await app.request("http://localhost/admin", { headers }, env())).status).toBe(403);
    const denied = await app.request("http://localhost/expenses", {
      method: "POST",
      headers,
      body: new URLSearchParams({ name: "Lamp", amount: "10.00", date: "2026-12-21", person: "Toby" }),
    }, env());
    expect(denied.status).toBe(403);
    const tagDenied = await app.request("http://localhost/tags", {
      method: "POST",
      headers,
      body: new URLSearchParams({ name: "kitchen" }),
    }, env());
    expect(tagDenied.status).toBe(403);
  });

  it("lets a writer add an expense from its own page", async () => {
    const ledger = memoryLedger();
    await ledger.addPerson("Fleur");
    const app = appFor(ledger);
    const headers = { Cookie: await cookie(["expenses:write"]), Origin: "http://localhost" };
    const list = await app.request("http://localhost/expenses", { headers }, env());
    const listHtml = await list.text();
    expect(listHtml).toContain('href="/expenses/new"');
    expect(listHtml).toContain("Add expense");
    expect(listHtml).toContain('href="/admin"');
    expect(listHtml).toContain("<title>Expenses</title>");
    const page = await app.request("http://localhost/expenses/new", { headers }, env());
    expect(page.status).toBe(200);
    const newHtml = await page.text();
    expect(newHtml).toContain("Add expense");
    expect(newHtml).toContain("<title>Expenses</title>");
    expect(newHtml).toContain('class="control"');
    const invalid = await app.request("http://localhost/expenses", {
      method: "POST",
      headers,
      body: new URLSearchParams({
        name: "Lamp",
        amount: "nope",
        date: "2026-12-21",
        person: "Fleur",
      }),
    }, env());
    expect(invalid.status).toBe(400);
    const invalidHtml = await invalid.text();
    expect(invalidHtml).toContain("Lamp");
    expect(invalidHtml).toContain("nope");
    expect(invalidHtml).toContain('class="wrap"');
    const created = await app.request("http://localhost/expenses", {
      method: "POST",
      headers,
      body: new URLSearchParams({
        name: "Lamp",
        amount: "12,50",
        date: "2026-12-21",
        person: "Fleur",
        settled: "yes",
      }),
    }, env());
    expect(created.status).toBe(302);
    expect(created.headers.get("location")).toBe("/expenses?notice=added");
    const rows = await ledger.listExpenses({ limit: 10, offset: 0 });
    expect(rows).toMatchObject([{ name: "Lamp", amountCents: 1250, person: "Fleur", settled: true }]);
    expect(created.headers.get("cache-control")).toBe("private, no-store");

    const removedCategory = await app.request("http://localhost/categories", {
      method: "POST",
      headers,
      body: new URLSearchParams({ name: "Tuin" }),
    }, env());
    expect(removedCategory.status).toBe(404);
    const addedPerson = await app.request("http://localhost/people", {
      method: "POST",
      headers,
      body: new URLSearchParams({ name: "Alex" }),
    }, env());
    expect(addedPerson.status).toBe(302);
    expect(addedPerson.headers.get("location")).toBe("/admin?notice=person");
    const admin = await app.request("http://localhost/admin", { headers }, env());
    const adminHtml = await admin.text();
    expect(adminHtml).not.toContain("Add category");
    expect(adminHtml).not.toContain('action="/categories"');
    expect(adminHtml).toContain("Add person");
    expect(adminHtml).toContain('action="/people"');
  });

  it("charts the ledger above the list and zooms it by date", async () => {
    const ledger = await seedReaderLedger();
    const app = appFor(ledger);
    const headers = { Cookie: await cookie(["expenses:read"]), Origin: "http://localhost" };
    const page = await app.request("http://localhost/expenses", { headers }, env());
    const html = await page.text();
    const nonce = /nonce-([a-f0-9]+)/.exec(page.headers.get("content-security-policy") ?? "")?.[1];
    expect(nonce).toBeTruthy();
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).toContain('bar.removeAttribute("title")');
    expect(html).not.toContain("innerHTML");
    expect(html.indexOf('class="series"')).toBeLessThan(html.indexOf("<table"));
    expect(html).toContain('data-base="/expenses"');
    expect(html).toContain("Each bar is a day.");
    expect(html).toContain("Drag across the bars to filter the list, or choose one bar.");
    expect(html).toContain("gap: 2px");
    expect(html).toContain('aria-label="Expenses by day"');
    expect(html).toContain('data-from="2026-01-01"');
    expect(html).toContain('data-from="2026-01-06"');
    expect(html).toContain('data-from="2026-02-01"');
    expect(html).not.toContain(">All dates<");
    const paint = html.match(/<a class="bar"[^>]*data-from="2026-01-06"[^>]*>/)?.[0] ?? "";
    expect(paint).toContain('href="/expenses?from=2026-01-06&amp;to=2026-01-06"');
    expect(paint).toContain("untagged");
    expect(paint).toContain("€19.95");

    const filtered = await app.request("http://localhost/expenses?person=Toby", { headers }, env());
    const filteredHtml = await filtered.text();
    expect(filteredHtml).not.toContain('data-from="2026-02-01"');
    expect(filteredHtml).toContain('data-from="2026-01-02"');
    expect(filteredHtml).toContain('data-base="/expenses?person=Toby"');
    expect(filteredHtml).toContain('href="/expenses?from=2026-01-01&amp;to=2026-01-01&amp;person=Toby"');

    const sorted = await app.request("http://localhost/expenses?person=Toby&sort=name&order=asc", { headers }, env());
    const sortedHtml = await sorted.text();
    expect(sortedHtml).toContain('data-base="/expenses?person=Toby&amp;sort=name&amp;order=asc"');
    expect(sortedHtml).toContain(
      'href="/expenses?from=2026-01-01&amp;to=2026-01-01&amp;person=Toby&amp;sort=name&amp;order=asc"',
    );

    const zoomed = await app.request("http://localhost/expenses?from=2026-01-01&to=2026-01-31", { headers }, env());
    const zoomedHtml = await zoomed.text();
    expect(zoomedHtml).toContain(">All dates<");
    expect(zoomedHtml).toContain('<a href="/expenses">All dates</a>');
    expect(zoomedHtml).toContain('data-from="2026-01-02"');
    expect(zoomedHtml).toContain('href="/expenses?from=2026-01-02&amp;to=2026-01-02"');
    expect(zoomedHtml).toContain("Paint");
    expect(zoomedHtml).toContain("Brush");
    expect(zoomedHtml).not.toContain("Seeds");

    const kept = await app.request(
      "http://localhost/expenses?person=Toby&from=2026-01-01&to=2026-01-06",
      { headers },
      env(),
    );
    const keptHtml = await kept.text();
    expect(keptHtml).toContain('<a href="/expenses?person=Toby">All dates</a>');
    expect(keptHtml).not.toContain("Seeds");

    const outside = await app.request("http://localhost/expenses?from=2026-06-01&to=2026-06-30", { headers }, env());
    const outsideHtml = await outside.text();
    expect(outsideHtml).not.toContain('class="series"');
    expect(outsideHtml).toContain("No expenses in these dates.");
    expect(outsideHtml).toContain(">All dates<");
    expect(outsideHtml).not.toContain("<script");

    const empty = appFor(memoryLedger());
    const emptyPage = await empty.request("http://localhost/expenses", { headers }, env());
    expect(await emptyPage.text()).not.toContain('class="series"');

    const tagged = memoryLedger();
    await tagged.addPerson("Toby");
    await tagged.addTag("kitchen");
    await tagged.addTag("roof-repair");
    await tagged.addExpense({
      spentOn: "2026-01-06",
      name: "Lamp",
      amountCents: 1250,
      person: "Toby",
      settled: true,
      tags: ["kitchen", "roof-repair"],
    });
    const taggedPage = await appFor(tagged).request("http://localhost/expenses", { headers }, env());
    const taggedHtml = await taggedPage.text();
    const lamp = taggedHtml.match(/<a class="bar"[^>]*data-from="2026-01-06"[^>]*>/)?.[0] ?? "";
    expect(lamp).toContain("Tags overlap.");
    expect(lamp).toContain("kitchen · 1 · €12.50");
    expect(lamp).toContain("roof-repair · 1 · €12.50");
    expect(lamp).not.toContain("untagged");
  });

  it("lets a writer correct and delete an expense", async () => {
    const ledger = memoryLedger();
    await ledger.addPerson("Toby");
    const saved = await ledger.addExpense({
      spentOn: "2026-01-06",
      name: "Paint",
      amountCents: 1995,
      person: "Toby",
      settled: true,
      tags: [],
      metadata: { source: "manual", "synci.io/account-id": "acc-1" },
    });
    const app = appFor(ledger);
    const headers = { Cookie: await cookie(["expenses:write"]), Origin: "http://localhost" };
    const reader = { Cookie: await cookie(["expenses:read"]), Origin: "http://localhost" };
    const denied = await app.request(`http://localhost/expenses/${saved.id}`, { headers: reader }, env());
    expect(denied.status).toBe(403);
    const named = await app.request("http://localhost/expenses", { headers }, env());
    const namedHtml = await named.text();
    expect(namedHtml).toContain(
      `<a class="name" href="/expenses/${saved.id}"><span class="clip" aria-hidden="true">Paint</span><span class="full">Paint</span></a>`,
    );
    expect(namedHtml).not.toContain('title="Paint"');
    expect(namedHtml).not.toContain(">Edit<");
    const longName = "Quarterly garden supplies for the north border beds";
    expect(longName.length).toBeGreaterThan(48);
    await ledger.addExpense({
      spentOn: "2026-03-01",
      name: longName,
      amountCents: 100,
      person: "Toby",
      settled: true,
      tags: [],
    });
    const longPage = await app.request("http://localhost/expenses", { headers }, env());
    const longHtml = await longPage.text();
    expect(longHtml).toContain(`title="${longName}"`);
    expect(longHtml).toContain(`<span class="full">${longName}</span>`);
    expect(longHtml).not.toContain("…");
    expect(longHtml).not.toContain(`${longName.slice(0, 48)}...`);
    const edit = await app.request(`http://localhost/expenses/${saved.id}`, { headers }, env());
    expect(edit.status).toBe(200);
    const editHtml = await edit.text();
    expect(editHtml).toContain("Paint");
    expect(editHtml).toContain("<title>Expenses</title>");
    expect(editHtml).toContain('<h1 class="title">Expenses</h1>');
    expect(editHtml).toContain('href="/expenses"');
    expect(editHtml).toContain('class="wrap"');
    expect(editHtml).toContain('class="control"');
    expect(editHtml).toContain("<h2>Metadata</h2>");
    expect(editHtml).toContain('class="data meta"');
    expect(editHtml).toContain('<td class="key">source</td><td>manual</td>');
    expect(editHtml).toContain('<td class="key">synci.io/account-id</td><td>acc-1</td>');
    expect(editHtml).toContain("text-transform: none");
    const updated = await app.request(`http://localhost/expenses/${saved.id}`, {
      method: "POST",
      headers,
      body: new URLSearchParams({
        name: "Lamp",
        amount: "10.00",
        date: "2026-12-21",
        person: "Toby",
      }),
    }, env());
    expect(updated.status).toBe(302);
    expect(updated.headers.get("location")).toBe("/expenses?notice=saved");
    expect(await ledger.getExpense(saved.id)).toMatchObject({
      name: "Lamp",
      amountCents: 1000,
      settled: false,
      metadata: { source: "manual", "synci.io/account-id": "acc-1" },
    });
    const removed = await app.request(`http://localhost/expenses/${saved.id}/delete`, {
      method: "POST",
      headers,
    }, env());
    expect(removed.status).toBe(302);
    expect(removed.headers.get("location")).toBe("/expenses?notice=deleted");
    expect(await ledger.getExpense(saved.id)).toBeNull();
  });

  it("lets a writer attach kebab-case tags and filter by all of them", async () => {
    const ledger = memoryLedger();
    await ledger.addPerson("Toby");
    const app = appFor(ledger);
    const headers = { Cookie: await cookie(["expenses:write"]), Origin: "http://localhost" };

    const rejected = await app.request("http://localhost/tags", {
      method: "POST",
      headers,
      body: new URLSearchParams({ name: "Kitchen" }),
    }, env());
    expect(rejected.status).toBe(400);
    expect(await rejected.text()).toContain("lowercase kebab-case");
    expect(await ledger.listTags()).toEqual([]);

    const kitchen = await app.request("http://localhost/tags", {
      method: "POST",
      headers,
      body: new URLSearchParams({ name: "kitchen" }),
    }, env());
    expect(kitchen.status).toBe(302);
    expect(kitchen.headers.get("location")).toBe("/admin?notice=tag");
    const roof = await app.request("http://localhost/tags", {
      method: "POST",
      headers,
      body: new URLSearchParams({ name: "roof-repair" }),
    }, env());
    expect(roof.status).toBe(302);
    const duplicate = await app.request("http://localhost/tags", {
      method: "POST",
      headers,
      body: new URLSearchParams({ name: "kitchen" }),
    }, env());
    expect(duplicate.status).toBe(400);
    expect(await duplicate.text()).toContain("already exists");

    const admin = await app.request("http://localhost/admin?notice=tag", { headers }, env());
    const adminHtml = await admin.text();
    expect(adminHtml).toContain("Tag added.");
    expect(adminHtml).toContain("Add tag");
    expect(adminHtml).toContain('action="/tags"');
    expect(adminHtml).toContain("kitchen");
    expect(adminHtml).toContain("roof-repair");

    const badTag = new URLSearchParams({
      name: "Nope",
      amount: "1.00",
      date: "2026-12-21",
      person: "Toby",
    });
    badTag.append("tag", "Kitchen");
    const badExpense = await app.request("http://localhost/expenses", { method: "POST", headers, body: badTag }, env());
    expect(badExpense.status).toBe(400);
    expect(await badExpense.text()).toContain("lowercase kebab-case");
    expect(await ledger.listExpenses({ limit: 10, offset: 0 })).toEqual([]);

    const form = new URLSearchParams({
      name: "Lamp",
      amount: "10.00",
      date: "2026-12-21",
      person: "Toby",
      settled: "yes",
    });
    form.append("tag", "roof-repair");
    form.append("tag", "kitchen");
    const created = await app.request("http://localhost/expenses", { method: "POST", headers, body: form }, env());
    expect(created.status).toBe(302);
    const rows = await ledger.listExpenses({ limit: 10, offset: 0 });
    expect(rows).toMatchObject([{ name: "Lamp", tags: ["kitchen", "roof-repair"] }]);

    const paint = new URLSearchParams({
      name: "Brush",
      amount: "2.50",
      date: "2026-12-20",
      person: "Toby",
      settled: "yes",
    });
    paint.append("tag", "kitchen");
    expect((await app.request("http://localhost/expenses", { method: "POST", headers, body: paint }, env())).status).toBe(302);

    const list = await app.request("http://localhost/expenses", { headers }, env());
    const listHtml = await list.text();
    expect(listHtml).toContain('href="/expenses?tag=kitchen"');
    expect(listHtml).toContain('href="/expenses?tag=roof-repair"');
    expect(listHtml).not.toContain(">Category<");
    expect(listHtml.indexOf(">Name<")).toBeLessThan(listHtml.indexOf(">Tags<"));
    expect(listHtml.indexOf(">Tags<")).toBeLessThan(listHtml.indexOf(">Paid by<"));

    const both = await app.request("http://localhost/expenses?tag=roof-repair&tag=kitchen", { headers }, env());
    const bothHtml = await both.text();
    expect(bothHtml).toContain("Lamp");
    expect(bothHtml).not.toContain("Brush");
    expect(bothHtml).toContain("Tag kitchen");
    expect(bothHtml).toContain("Tag roof-repair");

    const reports = await app.request("http://localhost/reports", { headers }, env());
    const reportHtml = await reports.text();
    expect(reportHtml).toContain("Tag totals overlap");
    expect(reportHtml).toContain("€12.50");
    expect(reportHtml).not.toContain("€22.50");
    expect(reportHtml).toContain('href="/expenses?tag=kitchen"');

    const saved = rows[0];
    const edit = await app.request(`http://localhost/expenses/${saved.id}`, { headers }, env());
    const editHtml = await edit.text();
    expect(editHtml).toContain('value="kitchen" checked');
    expect(editHtml).toContain('value="roof-repair" checked');

    const replaced = new URLSearchParams({
      name: "Lamp",
      amount: "10.00",
      date: "2026-12-21",
      person: "Toby",
      settled: "yes",
    });
    replaced.append("tag", "kitchen");
    expect((await app.request(`http://localhost/expenses/${saved.id}`, {
      method: "POST",
      headers,
      body: replaced,
    }, env())).status).toBe(302);
    expect(await ledger.getExpense(saved.id)).toMatchObject({ tags: ["kitchen"] });

    const cleared = new URLSearchParams({
      name: "Lamp",
      amount: "10.00",
      date: "2026-12-21",
      person: "Toby",
      settled: "yes",
    });
    expect((await app.request(`http://localhost/expenses/${saved.id}`, {
      method: "POST",
      headers,
      body: cleared,
    }, env())).status).toBe(302);
    expect(await ledger.getExpense(saved.id)).toMatchObject({ tags: [] });
  });

  it("404s an expense id that is not a positive integer", async () => {
    const ledger = memoryLedger();
    const app = appFor(ledger);
    const headers = { Cookie: await cookie(["expenses:write"]), Origin: "http://localhost" };
    for (const id of ["abc", "1.5", "0", "1e2", "9007199254740993"]) {
      const edit = await app.request(`http://localhost/expenses/${id}`, { headers }, env());
      expect(edit.status, id).toBe(404);
      const saved = await app.request(`http://localhost/expenses/${id}`, {
        method: "POST",
        headers,
        body: new URLSearchParams({ name: "Lamp" }),
      }, env());
      expect(saved.status, id).toBe(404);
      const removed = await app.request(`http://localhost/expenses/${id}/delete`, {
        method: "POST",
        headers,
      }, env());
      expect(removed.status, id).toBe(404);
    }
  });

  it("rejects MCP calls without a bearer token", async () => {
    const app = appFor(memoryLedger());
    const response = await app.request("/mcp", { method: "POST", body: "{}" }, env());
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('scope="expenses"');
  });

  it("refuses a stream on the MCP endpoint", async () => {
    const app = appFor(memoryLedger());
    const response = await app.request("/mcp", { method: "GET" }, env());
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(response.headers.get("location")).toBeNull();
  });

  it("serves home-screen icons and the manifest without a session", async () => {
    const app = appFor(memoryLedger());
    const icon = await app.request("/apple-touch-icon.png", {}, env());
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/png");
    expect(icon.headers.get("cache-control")).toBe("public, max-age=86400");
    const bytes = new Uint8Array(await icon.arrayBuffer());
    expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const manifest = await app.request("/manifest.webmanifest", {}, env());
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("content-type")).toContain("application/manifest+json");
    expect(await manifest.json()).toMatchObject({
      name: "Expenses",
      short_name: "Expenses",
      display: "standalone",
      start_url: "/expenses",
    });
  });

  it("marks the ledger pages as a standalone home-screen app", async () => {
    const ledger = await seedReaderLedger();
    const app = appFor(ledger);
    const headers = { Cookie: await cookie(["expenses:read"]), Origin: "http://localhost" };
    const page = await app.request("http://localhost/expenses", { headers }, env());
    const html = await page.text();
    expect(html).toContain("viewport-fit=cover");
    expect(html).toContain('apple-mobile-web-app-title" content="Expenses"');
    expect(html).toContain('rel="manifest"');
    expect(html).toContain('rel="apple-touch-icon"');
  });
});
