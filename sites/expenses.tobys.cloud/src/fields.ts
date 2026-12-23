const LABEL_MAX = 80;
const EXPENSE_NAME_MAX = 200;
const TAG_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const TAG_ERROR = "Tag must be lowercase kebab-case, such as kitchen or roof-repair.";
export const TAGS_ERROR = "Tags must be lowercase kebab-case, such as kitchen or roof-repair.";

export function cleanLabel(raw: string, max = LABEL_MAX): string | null {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > max) {
    return null;
  }
  return name;
}

export function cleanExpenseName(raw: string): string | null {
  return cleanLabel(raw, EXPENSE_NAME_MAX);
}

/** Lowercase kebab-case. Rejects capitals, spaces, and underscores. Does not rewrite them. */
export function parseTag(raw: string): string | null {
  const name = raw.trim();
  if (!name || name.length > LABEL_MAX || !TAG_NAME.test(name)) {
    return null;
  }
  return name;
}

/** Calendar date, YYYY-MM-DD. Rejects impossible days. */
export function parseDate(raw: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return null;
  }
  const [year, month, day] = raw.split("-").map((part) => Number(part));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return raw;
}

/**
 * Euro amount as integer cents.
 * `1234.50` and `1.234,50` are both 123450. A lone dot is a decimal point.
 */
export function parseAmount(raw: string): number | null {
  let text = raw.trim().replace(/€/g, "").replace(/\s/g, "");
  if (!text) {
    return null;
  }
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    text = comma > dot ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  } else if (comma >= 0) {
    text = text.replace(",", ".");
  }
  if (!/^\d+\.\d{1,2}$/.test(text) && !/^\d+$/.test(text)) {
    return null;
  }
  const [whole, frac = ""] = text.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 100_000_000_00) {
    return null;
  }
  return cents;
}

export function formatEuros(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}€${whole}.${frac}`;
}

/** Value for an amount input. Dot decimal, no thousands separator. */
export function formatAmountInput(cents: number): string {
  const whole = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, "0");
  return `${whole}.${frac}`;
}

export function parseSettled(value: unknown): boolean | null {
  if (value === undefined || value === null || value === "") {
    return true;
  }
  if (value === true || value === 1) {
    return true;
  }
  if (value === false || value === 0) {
    return false;
  }
  if (typeof value !== "string") {
    return null;
  }
  const text = value.trim().toLowerCase();
  if (text === "yes" || text === "true" || text === "1") {
    return true;
  }
  if (text === "no" || text === "false" || text === "0") {
    return false;
  }
  return null;
}
