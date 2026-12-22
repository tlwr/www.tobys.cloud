import { describe, expect, it } from "vitest";
import { formatEuros, parseAmount, parseDate } from "./fields";
import { memoryLedger } from "./memory";
import { callTool } from "./mcp";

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
});

describe("ledger", () => {
  it("adds an expense only when the category and person exist", async () => {
    const ledger = memoryLedger();
    const caller = { email: "toby@toby.codes", write: true };
    const reader = { email: "toby@toby.codes", write: false };
    expect((await callTool(ledger, caller, "add_expense", {
      name: "Lamp",
      amount: "12.50",
      date: "2026-12-21",
      category: "Keuken",
      person: "Toby",
    })).isError).toBe(true);

    expect((await callTool(ledger, reader, "add_category", { name: "Keuken" })).isError).toBe(true);
    await callTool(ledger, caller, "add_category", { name: "Keuken" });
    await callTool(ledger, caller, "add_person", { name: "Toby" });
    const added = await callTool(ledger, caller, "add_expense", {
      name: "Lamp",
      amount: "1.234,50",
      date: "2026-12-21",
      category: "keuken",
      person: "toby",
      settled: false,
    });
    expect(added.isError).toBeUndefined();
    expect(JSON.parse(added.text)).toMatchObject({
      name: "Lamp",
      amount: "1234.50",
      category: "Keuken",
      person: "Toby",
      settled: false,
    });

    const summary = JSON.parse((await callTool(ledger, reader, "summarize_expenses", { by: "year" })).text) as {
      key: string;
      amount: string;
    }[];
    expect(summary).toEqual([{ key: "2026", count: 1, amount: "1234.50", amount_cents: 123450 }]);
  });

  it("recategorizes an expense without rewriting the other fields", async () => {
    const ledger = memoryLedger();
    const caller = { email: "toby@toby.codes", write: true };
    const reader = { email: "toby@toby.codes", write: false };
    await callTool(ledger, caller, "add_category", { name: "Keuken" });
    await callTool(ledger, caller, "add_category", { name: "Huis" });
    await callTool(ledger, caller, "add_person", { name: "Toby" });
    const added = JSON.parse(
      (
        await callTool(ledger, caller, "add_expense", {
          name: "Lamp",
          amount: "12.50",
          date: "2026-12-21",
          category: "Keuken",
          person: "Toby",
          settled: false,
        })
      ).text,
    ) as { id: number };

    expect(
      (
        await callTool(ledger, reader, "update_expense", {
          id: added.id,
          category: "Huis",
        })
      ).isError,
    ).toBe(true);

    const moved = await callTool(ledger, caller, "update_expense", {
      id: added.id,
      category: "huis",
    });
    expect(moved.isError).toBeUndefined();
    expect(JSON.parse(moved.text)).toMatchObject({
      id: added.id,
      name: "Lamp",
      amount: "12.50",
      date: "2026-12-21",
      category: "Huis",
      person: "Toby",
      settled: false,
    });

    const missing = await callTool(ledger, caller, "update_expense", {
      id: added.id,
      category: "Missing",
    });
    expect(missing.isError).toBe(true);
    expect(JSON.parse((await callTool(ledger, reader, "get_expense", { id: added.id })).text)).toMatchObject({
      category: "Huis",
    });

    expect((await callTool(ledger, caller, "update_expense", { id: added.id })).text).toBe(
      "Send a field to change, such as category.",
    );
    expect((await callTool(ledger, caller, "update_expense", { id: 99, category: "Huis" })).text).toBe(
      "Expense not found.",
    );
  });
});
