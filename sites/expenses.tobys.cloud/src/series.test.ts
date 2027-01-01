import { describe, expect, it } from "vitest";
import type { ExpenseRow, SeriesDay } from "./ledger";
import { memoryLedger } from "./memory";
import {
  axisLabel,
  bucketLines,
  bucketSeries,
  bucketUnit,
  daysFromExpenses,
  mergeSeries,
  tagsOverlap,
} from "./series";

function plus(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function row(id: number, spentOn: string, amountCents: number, tags: string[] = []): ExpenseRow {
  return { id, spentOn, name: "Item", amountCents, person: "Toby", settled: true, tags, metadata: {} };
}

describe("expense series", () => {
  it("picks day, week, then month from the span", () => {
    const start = "2026-01-01";
    expect(bucketUnit(start, plus(start, 62))).toBe("day");
    expect(bucketUnit(start, plus(start, 63))).toBe("week");
    expect(bucketUnit(start, plus(start, 180))).toBe("week");
    expect(bucketUnit(start, plus(start, 181))).toBe("month");
  });

  it("sums a week and keeps the empty weeks between", () => {
    const start = "2026-01-01";
    const days = daysFromExpenses([
      row(1, start, 100),
      row(2, plus(start, 1), 50),
      row(3, plus(start, 70), 10),
    ]);
    const { unit, buckets } = bucketSeries(days);
    expect(unit).toBe("week");
    expect(buckets[0]).toMatchObject({
      from: "2025-12-29",
      to: "2026-01-04",
      label: "29 Dec 2025 – 4 Jan 2026",
      count: 2,
      amountCents: 150,
    });
    expect(buckets.some((bucket) => bucket.count === 0)).toBe(true);
    expect(axisLabel(buckets[0], "week", false)).toBe("29 Dec");
    expect(axisLabel(buckets[0], "week", true)).toBe("29 Dec 2025");
  });

  it("keeps an empty month inside a long span", () => {
    const end = plus("2026-01-15", 181);
    const { unit, buckets } = bucketSeries(
      daysFromExpenses([row(1, "2026-01-15", 100), row(2, end, 100)]),
    );
    expect(unit).toBe("month");
    expect(buckets[0]).toMatchObject({ from: "2026-01-01", to: "2026-01-31", count: 1 });
    expect(buckets.some((bucket) => bucket.from === "2026-02-01" && bucket.count === 0)).toBe(true);
    expect(axisLabel(buckets[0], "month", false)).toBe("Jan");
    expect(axisLabel(buckets[0], "month", true)).toBe("Jan 2026");
  });

  it("extends the window to the requested dates, including empty days", () => {
    const { unit, buckets } = bucketSeries(daysFromExpenses([row(1, "2026-01-06", 1995)]), {
      from: "2026-01-01",
      to: "2026-01-31",
    });
    expect(unit).toBe("day");
    expect(buckets).toHaveLength(31);
    expect(buckets[0]).toMatchObject({ from: "2026-01-01", count: 0 });
    expect(buckets[5]).toMatchObject({ from: "2026-01-06", count: 1, amountCents: 1995 });
    expect(buckets[buckets.length - 1]).toMatchObject({ from: "2026-01-31", to: "2026-01-31", count: 0 });
    expect(bucketSeries([])).toEqual({ unit: "day", buckets: [] });
  });

  it("says when tag totals overlap, and keeps an untagged line", () => {
    const overlapped = bucketSeries(
      daysFromExpenses([row(1, "2026-01-06", 1250, ["kitchen", "roof-repair"])]),
    ).buckets[0];
    expect(tagsOverlap(overlapped)).toBe(true);
    expect(overlapped.tags).toEqual([
      { tag: "kitchen", count: 1, amountCents: 1250 },
      { tag: "roof-repair", count: 1, amountCents: 1250 },
    ]);
    expect(bucketLines(overlapped)).toEqual([
      "6 Jan 2026",
      "€12.50 · 1 transaction",
      "kitchen · 1 · €12.50",
      "roof-repair · 1 · €12.50",
      "Tags overlap.",
    ]);

    const mixed = bucketSeries(
      daysFromExpenses([row(1, "2026-01-01", 100), row(2, "2026-01-01", 200, ["kitchen"])]),
    ).buckets[0];
    expect(tagsOverlap(mixed)).toBe(false);
    expect(bucketLines(mixed)).toEqual([
      "1 Jan 2026",
      "€3.00 · 2 transactions",
      "kitchen · 1 · €2.00",
      "untagged · 1 · €1.00",
    ]);
  });

  it("joins the daily totals to the tag rows and drops a tag with no day", () => {
    const days = mergeSeries(
      [{ date: "2026-01-06", count: 1, amountCents: 1250, untaggedCount: 0, untaggedCents: 0 }],
      [
        { date: "2026-01-06", tag: "roof-repair", count: 1, amountCents: 1250 },
        { date: "2026-01-06", tag: "kitchen", count: 1, amountCents: 1250 },
        { date: "2026-02-01", tag: "kitchen", count: 1, amountCents: 500 },
      ],
    );
    expect(days).toEqual([
      {
        date: "2026-01-06",
        count: 1,
        amountCents: 1250,
        untaggedCount: 0,
        untaggedCents: 0,
        tags: [
          { tag: "kitchen", count: 1, amountCents: 1250 },
          { tag: "roof-repair", count: 1, amountCents: 1250 },
        ],
      },
    ]);
  });

  it("filters the memory series by person, dates, and every tag", async () => {
    const ledger = memoryLedger();
    await ledger.addPerson("Toby");
    await ledger.addPerson("Fleur");
    await ledger.addTag("kitchen");
    await ledger.addTag("roof-repair");
    await ledger.addExpense(row(0, "2026-01-01", 100));
    await ledger.addExpense({ ...row(0, "2026-01-06", 1250, ["kitchen", "roof-repair"]), name: "Lamp" });
    await ledger.addExpense({ ...row(0, "2026-02-01", 500, ["kitchen"]), person: "Fleur", name: "Seeds" });

    const toby = await ledger.series({ person: "Toby" });
    expect(toby.map((day) => day.date)).toEqual(["2026-01-01", "2026-01-06"]);
    expect(toby[0]).toMatchObject({ untaggedCount: 1, untaggedCents: 100, tags: [] });
    expect(toby[1].tags.map((tag) => tag.tag)).toEqual(["kitchen", "roof-repair"]);

    const january = await ledger.series({ from: "2026-01-01", to: "2026-01-31" });
    expect(january.map((day) => day.date)).toEqual(["2026-01-01", "2026-01-06"]);

    const both = await ledger.series({ tags: ["kitchen", "roof-repair"] });
    expect(both.map((day) => day.date)).toEqual(["2026-01-06"]);
    const listed: SeriesDay[] = both;
    expect(listed[0].count).toBe(1);
  });
});
