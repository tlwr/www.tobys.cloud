import { describe, expect, it } from "vitest";
import { formatEuros, parseAmount, parseDate, parseTag } from "./fields";
import { memoryLedger } from "./memory";
import { callTool, mcpTools } from "./mcp";

describe("amounts", () => {
  it("reads dot decimals and Dutch grouping", () => {
    expect(parseAmount("1234.50")).toBe(123450);
    expect(parseAmount("1.234,50")).toBe(123450);
    expect(parseAmount("€12.345,67")).toBe(1234567);
    expect(parseAmount("0")).toBeNull();
    expect(parseAmount("")).toBeNull();
  });

  it("rejects a day that does not exist", () => {
    expect(parseDate("2026-02-31")).toBeNull();
    expect(parseDate("2026-09-26")).toBe("2026-09-26");
  });

  it("formats cents with a thousands separator", () => {
    expect(formatEuros(1234567)).toBe("€12,345.67");
  });

  it("accepts lowercase kebab-case tags and rejects the rest", () => {
    expect(parseTag("kitchen")).toBe("kitchen");
    expect(parseTag("roof-repair")).toBe("roof-repair");
    expect(parseTag("2nd-floor")).toBe("2nd-floor");
    expect(parseTag(" kitchen ")).toBe("kitchen");
    expect(parseTag("Kitchen")).toBeNull();
    expect(parseTag("roof repair")).toBeNull();
    expect(parseTag("roof_repair")).toBeNull();
    expect(parseTag("roof--repair")).toBeNull();
    expect(parseTag("-roof")).toBeNull();
    expect(parseTag("roof-")).toBeNull();
    expect(parseTag("")).toBeNull();
  });
});

describe("ledger", () => {
  it("adds an expense only when the person exists", async () => {
    const ledger = memoryLedger();
    const caller = { email: "toby@toby.codes", write: true };
    const reader = { email: "toby@toby.codes", write: false };
    expect((await callTool(ledger, caller, "add_expense", {
      name: "Lamp",
      amount: "12.50",
      date: "2026-12-21",
      person: "Toby",
    })).isError).toBe(true);
    expect((await callTool(ledger, caller, "list_categories", {})).text).toBe("Unknown tool.");
    expect((await callTool(ledger, caller, "add_category", { name: "Keuken" })).text).toBe("Unknown tool.");

    expect((await callTool(ledger, reader, "add_person", { name: "Toby" })).isError).toBe(true);
    await callTool(ledger, caller, "add_person", { name: "Toby" });
    const added = await callTool(ledger, caller, "add_expense", {
      name: "Lamp",
      amount: "1.234,50",
      date: "2026-12-21",
      person: "toby",
      settled: false,
    });
    expect(added.isError).toBeUndefined();
    const saved = JSON.parse(added.text) as Record<string, unknown>;
    expect(saved).toMatchObject({
      name: "Lamp",
      amount: "1234.50",
      person: "Toby",
      settled: false,
      tags: [],
    });
    expect(saved).not.toHaveProperty("category");
    expect((await callTool(ledger, reader, "summarize_expenses", { by: "category" })).text).toBe(
      "by must be year, person, or tag.",
    );

    const summary = JSON.parse((await callTool(ledger, reader, "summarize_expenses", { by: "year" })).text) as {
      key: string;
      amount: string;
    }[];
    expect(summary).toEqual([{ key: "2026", count: 1, amount: "1234.50", amount_cents: 123450 }]);
  });

  it("changes the person without rewriting the other fields", async () => {
    const ledger = memoryLedger();
    const caller = { email: "toby@toby.codes", write: true };
    const reader = { email: "toby@toby.codes", write: false };
    await callTool(ledger, caller, "add_person", { name: "Toby" });
    await callTool(ledger, caller, "add_person", { name: "Fleur" });
    const added = JSON.parse(
      (
        await callTool(ledger, caller, "add_expense", {
          name: "Lamp",
          amount: "12.50",
          date: "2026-12-21",
          person: "Toby",
          settled: false,
        })
      ).text,
    ) as { id: number };

    expect(
      (
        await callTool(ledger, reader, "update_expense", {
          id: added.id,
          person: "Fleur",
        })
      ).isError,
    ).toBe(true);

    const moved = await callTool(ledger, caller, "update_expense", {
      id: added.id,
      person: "fleur",
    });
    expect(moved.isError).toBeUndefined();
    expect(JSON.parse(moved.text)).toMatchObject({
      id: added.id,
      name: "Lamp",
      amount: "12.50",
      date: "2026-12-21",
      person: "Fleur",
      settled: false,
    });

    const missing = await callTool(ledger, caller, "update_expense", {
      id: added.id,
      person: "Missing",
    });
    expect(missing.isError).toBe(true);
    expect(JSON.parse((await callTool(ledger, reader, "get_expense", { id: added.id })).text)).toMatchObject({
      person: "Fleur",
    });

    expect((await callTool(ledger, caller, "update_expense", { id: added.id })).text).toBe(
      "Send a field to change, such as name.",
    );
    expect((await callTool(ledger, caller, "update_expense", { id: 99, person: "Fleur" })).text).toBe(
      "Expense not found.",
    );
  });

  it("keeps tags on a controlled kebab-case vocabulary", async () => {
    const ledger = memoryLedger();
    const caller = { email: "toby@toby.codes", write: true };
    const reader = { email: "toby@toby.codes", write: false };
    await callTool(ledger, caller, "add_person", { name: "Toby" });

    expect((await callTool(ledger, reader, "add_tag", { name: "kitchen" })).isError).toBe(true);
    expect((await callTool(ledger, caller, "add_tag", { name: "Kitchen" })).text).toContain("lowercase kebab-case");
    expect((await callTool(ledger, caller, "add_tag", { name: "roof repair" })).isError).toBe(true);
    await callTool(ledger, caller, "add_tag", { name: "kitchen" });
    await callTool(ledger, caller, "add_tag", { name: "roof-repair" });
    expect((await callTool(ledger, caller, "add_tag", { name: "kitchen" })).text).toBe("Tag already exists.");

    const invented = await callTool(ledger, caller, "add_expense", {
      name: "Lamp",
      amount: "10.00",
      date: "2026-12-21",
      person: "Toby",
      tags: ["new-room"],
    });
    expect(invented.isError).toBe(true);
    expect(invented.text).toBe('Unknown tag "new-room".');
    expect(JSON.parse((await callTool(ledger, reader, "list_expenses", {})).text)).toEqual([]);

    const added = JSON.parse(
      (
        await callTool(ledger, caller, "add_expense", {
          name: "Lamp",
          amount: "10.00",
          date: "2026-12-21",
          person: "Toby",
          tags: ["roof-repair", "kitchen", "kitchen"],
        })
      ).text,
    ) as { id: number; tags: string[] };
    expect(added.tags).toEqual(["kitchen", "roof-repair"]);

    await callTool(ledger, caller, "add_expense", {
      name: "Brush",
      amount: "2.50",
      date: "2026-12-20",
      person: "Toby",
      tags: ["kitchen"],
    });

    const named = await callTool(ledger, caller, "update_expense", { id: added.id, name: "Paint" });
    expect(JSON.parse(named.text)).toMatchObject({ name: "Paint", tags: ["kitchen", "roof-repair"] });

    const replaced = await callTool(ledger, caller, "update_expense", { id: added.id, tags: ["kitchen"] });
    expect(JSON.parse(replaced.text).tags).toEqual(["kitchen"]);
    const cleared = await callTool(ledger, caller, "update_expense", { id: added.id, tags: [] });
    expect(JSON.parse(cleared.text).tags).toEqual([]);
    const restored = await callTool(ledger, caller, "update_expense", {
      id: added.id,
      tags: ["kitchen", "roof-repair"],
    });
    expect(JSON.parse(restored.text).tags).toEqual(["kitchen", "roof-repair"]);

    expect((await callTool(ledger, caller, "update_expense", { id: added.id, tags: ["Kitchen"] })).text).toContain(
      "lowercase kebab-case",
    );
    expect(JSON.parse((await callTool(ledger, reader, "get_expense", { id: added.id })).text).tags).toEqual([
      "kitchen",
      "roof-repair",
    ]);

    const both = JSON.parse(
      (await callTool(ledger, reader, "list_expenses", { tags: ["kitchen", "roof-repair"] })).text,
    ) as { name: string }[];
    expect(both.map((row) => row.name)).toEqual(["Paint"]);

    const byTag = JSON.parse((await callTool(ledger, reader, "summarize_expenses", { by: "tag" })).text) as {
      key: string;
      count: number;
      amount_cents: number;
    }[];
    expect(byTag).toEqual([
      { key: "kitchen", count: 2, amount: "12.50", amount_cents: 1250 },
      { key: "roof-repair", count: 1, amount: "10.00", amount_cents: 1000 },
    ]);
    const byYear = JSON.parse((await callTool(ledger, reader, "summarize_expenses", { by: "year" })).text) as {
      count: number;
      amount_cents: number;
    }[];
    expect(byYear).toEqual([{ key: "2026", count: 2, amount: "12.50", amount_cents: 1250 }]);
  });

  it("stores metadata, merge-patches it, and filters with a label selector", async () => {
    const ledger = memoryLedger();
    const caller = { email: "toby@toby.codes", write: true };
    const reader = { email: "toby@toby.codes", write: false };
    await callTool(ledger, caller, "add_person", { name: "Toby" });

    const tools = mcpTools();
    const add = tools.find((tool) => tool.name === "add_expense");
    const update = tools.find((tool) => tool.name === "update_expense");
    const list = tools.find((tool) => tool.name === "list_expenses");
    expect(add?.inputSchema.properties).toHaveProperty("metadata");
    expect(update?.inputSchema.properties).toHaveProperty("metadata");
    expect(list?.inputSchema.properties).toHaveProperty("selector");
    expect(update?.description).toContain("merge patch");

    const added = JSON.parse(
      (
        await callTool(ledger, caller, "add_expense", {
          name: "Lamp",
          amount: "10.00",
          date: "2026-12-21",
          person: "Toby",
          metadata: {
            source: "synci",
            "synci.io/transaction-id": "txn-1",
            "synci.io/account-id": "acc-1",
          },
        })
      ).text,
    ) as { id: number; metadata: Record<string, string> };
    expect(added.metadata).toEqual({
      source: "synci",
      "synci.io/account-id": "acc-1",
      "synci.io/transaction-id": "txn-1",
    });
    expect(JSON.parse((await callTool(ledger, reader, "get_expense", { id: added.id })).text).metadata).toEqual(
      added.metadata,
    );

    const nested = await callTool(ledger, caller, "add_expense", {
      name: "Bad",
      amount: "1.00",
      date: "2026-12-21",
      person: "Toby",
      metadata: { source: { nested: true } },
    });
    expect(nested.isError).toBe(true);

    const patched = JSON.parse(
      (
        await callTool(ledger, caller, "update_expense", {
          id: added.id,
          metadata: { source: "manual", "synci.io/account-id": null, note: "kept-later" },
        })
      ).text,
    ) as { metadata: Record<string, string> };
    expect(patched.metadata).toEqual({
      note: "kept-later",
      source: "manual",
      "synci.io/transaction-id": "txn-1",
    });

    const renamed = JSON.parse(
      (await callTool(ledger, caller, "update_expense", { id: added.id, name: "Paint" })).text,
    ) as { name: string; metadata: Record<string, string> };
    expect(renamed.name).toBe("Paint");
    expect(renamed.metadata.source).toBe("manual");

    await callTool(ledger, caller, "add_expense", {
      name: "Brush",
      amount: "2.50",
      date: "2026-12-20",
      person: "Toby",
      metadata: { source: "synci", "synci.io/transaction-id": "txn-2" },
    });
    await callTool(ledger, caller, "add_expense", {
      name: "Seeds",
      amount: "3.00",
      date: "2026-12-19",
      person: "Toby",
    });

    const selected = JSON.parse(
      (await callTool(ledger, reader, "list_expenses", { selector: "source=synci" })).text,
    ) as { name: string }[];
    expect(selected.map((row) => row.name)).toEqual(["Brush"]);

    const byTxn = JSON.parse(
      (await callTool(ledger, reader, "list_expenses", { selector: "synci.io/transaction-id=txn-1" })).text,
    ) as { name: string }[];
    expect(byTxn.map((row) => row.name)).toEqual(["Paint"]);

    const both = JSON.parse(
      (
        await callTool(ledger, reader, "list_expenses", {
          selector: "source=synci,synci.io/transaction-id=txn-2",
        })
      ).text,
    ) as { name: string }[];
    expect(both.map((row) => row.name)).toEqual(["Brush"]);

    const notManual = JSON.parse(
      (await callTool(ledger, reader, "list_expenses", { selector: "source!=manual" })).text,
    ) as { name: string }[];
    expect(notManual.map((row) => row.name).sort()).toEqual(["Brush", "Seeds"]);

    const hasSource = JSON.parse(
      (await callTool(ledger, reader, "list_expenses", { selector: "source" })).text,
    ) as { name: string }[];
    expect(hasSource.map((row) => row.name).sort()).toEqual(["Brush", "Paint"]);

    expect((await callTool(ledger, reader, "list_expenses", { selector: "Not A Key=1" })).isError).toBe(true);
  });

  it("rejects a duplicate source transaction with the existing expense id", async () => {
    const ledger = memoryLedger();
    const caller = { email: "toby@toby.codes", write: true };
    await callTool(ledger, caller, "add_person", { name: "Toby" });
    const first = JSON.parse(
      (
        await callTool(ledger, caller, "add_expense", {
          name: "Lamp",
          amount: "10.00",
          date: "2026-12-21",
          person: "Toby",
          metadata: { source: "synci", "synci.io/transaction-id": "txn-1" },
        })
      ).text,
    ) as { id: number };

    const duplicate = await callTool(ledger, caller, "add_expense", {
      name: "Lamp copy",
      amount: "10.00",
      date: "2026-12-22",
      person: "Toby",
      metadata: { source: "synci", "synci.io/transaction-id": "txn-1" },
    });
    expect(duplicate.isError).toBe(true);
    expect(duplicate.structuredContent).toMatchObject({
      error: "duplicate_source_transaction",
      existing_id: first.id,
    });
    expect(duplicate.text).toContain("Duplicate source transaction");
    expect(duplicate.text).toContain(String(first.id));
    expect(duplicate.text).not.toContain("could not complete");

    const other = JSON.parse(
      (
        await callTool(ledger, caller, "add_expense", {
          name: "Brush",
          amount: "2.50",
          date: "2026-12-20",
          person: "Toby",
          metadata: { source: "ing-csv" },
        })
      ).text,
    ) as { id: number };
    const clash = await callTool(ledger, caller, "update_expense", {
      id: other.id,
      metadata: { source: "synci", "synci.io/transaction-id": "txn-1" },
    });
    expect(clash.isError).toBe(true);
    expect(clash.structuredContent).toMatchObject({
      error: "duplicate_source_transaction",
      existing_id: first.id,
    });
  });
});
