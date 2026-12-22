import { describe, expect, it } from "vitest";
import { toSummaryRow } from "./d1";
import { formatEuros } from "./fields";

describe("toSummaryRow", () => {
  it("reads the SQL alias amount_cents", () => {
    const row = toSummaryRow({ key: "2026", count: 14, amount_cents: 613278 });
    expect(row).toEqual({ key: "2026", count: 14, amountCents: 613278 });
    expect(formatEuros(row.amountCents)).toBe("€6,132.78");
  });

  it("treats a missing amount alias as zero", () => {
    const row = toSummaryRow({ key: "2026", count: 1, amount_cents: undefined });
    expect(row.amountCents).toBe(0);
    expect(formatEuros(row.amountCents)).toBe("€0.00");
    expect(formatEuros(row.amountCents)).not.toContain("NaN");
  });
});
