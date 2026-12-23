import { formatEuros } from "./fields";
import type { ExpenseRow, SeriesDay, SeriesTag } from "./ledger";

export type BucketUnit = "day" | "week" | "month";

export type ChartBucket = {
  from: string;
  to: string;
  label: string;
  count: number;
  amountCents: number;
  untaggedCount: number;
  untaggedCents: number;
  tags: SeriesTag[];
};

export type SeriesRange = { from?: string; to?: string };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function utcDate(iso: string): Date {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(iso: string, days: number): string {
  const date = utcDate(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return isoDate(date);
}

function addMonths(iso: string, months: number): string {
  const date = utcDate(iso);
  date.setUTCMonth(date.getUTCMonth() + months);
  return isoDate(date);
}

function monthStart(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

function monthEnd(iso: string): string {
  const [year, month] = iso.split("-").map(Number);
  return isoDate(new Date(Date.UTC(year, month, 0)));
}

function monday(iso: string): string {
  const date = utcDate(iso);
  const day = date.getUTCDay();
  const delta = day === 0 ? -6 : 1 - day;
  date.setUTCDate(date.getUTCDate() + delta);
  return isoDate(date);
}

function dayLabel(iso: string, withYear: boolean): string {
  const [, month, day] = iso.split("-").map(Number);
  const text = `${day} ${MONTHS[month - 1]}`;
  return withYear ? `${text} ${iso.slice(0, 4)}` : text;
}

function daysBetween(start: string, end: string): number {
  return Math.round((utcDate(end).getTime() - utcDate(start).getTime()) / 86400000);
}

/** Day bars up to about two months, then weeks, then months. */
export function bucketUnit(start: string, end: string): BucketUnit {
  const days = daysBetween(start, end);
  if (days <= 62) {
    return "day";
  }
  if (days <= 180) {
    return "week";
  }
  return "month";
}

function bounds(iso: string, unit: BucketUnit): { from: string; to: string } {
  if (unit === "week") {
    const from = monday(iso);
    return { from, to: addDays(from, 6) };
  }
  if (unit === "month") {
    return { from: monthStart(iso), to: monthEnd(iso) };
  }
  return { from: iso, to: iso };
}

function nextStart(from: string, unit: BucketUnit): string {
  if (unit === "week") {
    return addDays(from, 7);
  }
  if (unit === "month") {
    return addMonths(from, 1);
  }
  return addDays(from, 1);
}

function bucketLabel(from: string, to: string, unit: BucketUnit): string {
  if (unit === "month") {
    return `${MONTHS[Number(from.slice(5, 7)) - 1]} ${from.slice(0, 4)}`;
  }
  const withYear = from.slice(0, 4) !== to.slice(0, 4);
  if (unit === "week") {
    return `${dayLabel(from, withYear || true)} – ${dayLabel(to, true)}`;
  }
  return dayLabel(from, true);
}

function addTag(tags: SeriesTag[], tag: SeriesTag): void {
  const found = tags.find((item) => item.tag === tag.tag);
  if (found) {
    found.count += tag.count;
    found.amountCents += tag.amountCents;
    return;
  }
  tags.push({ ...tag });
}

export function daysFromExpenses(rows: readonly ExpenseRow[]): SeriesDay[] {
  const days = new Map<string, SeriesDay>();
  const sorted = [...rows].sort((a, b) => a.spentOn.localeCompare(b.spentOn) || a.id - b.id);
  for (const row of sorted) {
    const day = days.get(row.spentOn) ?? {
      date: row.spentOn,
      count: 0,
      amountCents: 0,
      untaggedCount: 0,
      untaggedCents: 0,
      tags: [],
    };
    day.count += 1;
    day.amountCents += row.amountCents;
    if (row.tags.length === 0) {
      day.untaggedCount += 1;
      day.untaggedCents += row.amountCents;
    } else {
      for (const tag of row.tags) {
        addTag(day.tags, { tag, count: 1, amountCents: row.amountCents });
      }
    }
    days.set(row.spentOn, day);
  }
  for (const day of days.values()) {
    day.tags.sort((a, b) => b.amountCents - a.amountCents || a.tag.localeCompare(b.tag));
  }
  return [...days.values()];
}

export type TagSlice = { date: string; tag: string; count: number; amountCents: number };

export type DaySlice = {
  date: string;
  count: number;
  amountCents: number;
  untaggedCount: number;
  untaggedCents: number;
};

/** Join the daily total query to the per-tag query. */
export function mergeSeries(days: readonly DaySlice[], tags: readonly TagSlice[]): SeriesDay[] {
  const byDate = new Map<string, SeriesDay>();
  for (const day of days) {
    byDate.set(day.date, { ...day, tags: [] });
  }
  for (const tag of tags) {
    const day = byDate.get(tag.date);
    if (!day) {
      continue;
    }
    addTag(day.tags, { tag: tag.tag, count: tag.count, amountCents: tag.amountCents });
  }
  return [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((day) => ({
      ...day,
      tags: [...day.tags].sort((a, b) => b.amountCents - a.amountCents || a.tag.localeCompare(b.tag)),
    }));
}

export function bucketSeries(days: readonly SeriesDay[], range: SeriesRange = {}): { unit: BucketUnit; buckets: ChartBucket[] } {
  if (days.length === 0) {
    return { unit: "day", buckets: [] };
  }
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const first = sorted[0].date;
  const last = sorted[sorted.length - 1].date;
  const start = range.from && range.from < first ? range.from : first;
  const end = range.to && range.to > last ? range.to : last;
  const unit = bucketUnit(start, end);
  const byKey = new Map<string, SeriesDay[]>();
  for (const day of sorted) {
    const key = bounds(day.date, unit).from;
    const group = byKey.get(key) ?? [];
    group.push(day);
    byKey.set(key, group);
  }
  const buckets: ChartBucket[] = [];
  let cursor = bounds(start, unit).from;
  const stop = bounds(end, unit).from;
  for (let guard = 0; cursor <= stop && guard < 240; guard += 1) {
    const { from, to } = bounds(cursor, unit);
    const group = byKey.get(from) ?? [];
    const tags: SeriesTag[] = [];
    let count = 0;
    let amountCents = 0;
    let untaggedCount = 0;
    let untaggedCents = 0;
    for (const day of group) {
      count += day.count;
      amountCents += day.amountCents;
      untaggedCount += day.untaggedCount;
      untaggedCents += day.untaggedCents;
      for (const tag of day.tags) {
        addTag(tags, tag);
      }
    }
    tags.sort((a, b) => b.amountCents - a.amountCents || a.tag.localeCompare(b.tag));
    buckets.push({
      from,
      to,
      label: bucketLabel(from, to, unit),
      count,
      amountCents,
      untaggedCount,
      untaggedCents,
      tags,
    });
    const next = nextStart(from, unit);
    if (next <= cursor) {
      break;
    }
    cursor = next;
  }
  return { unit, buckets };
}

export function tagsOverlap(bucket: ChartBucket): boolean {
  const tagged = bucket.count - bucket.untaggedCount;
  const listed = bucket.tags.reduce((sum, tag) => sum + tag.count, 0);
  return listed > tagged;
}

/** Lines for the hover tooltip. Tag lines do not sum to the total when they overlap. */
export function bucketLines(bucket: ChartBucket): string[] {
  const noun = bucket.count === 1 ? "transaction" : "transactions";
  const lines = [bucket.label, `${formatEuros(bucket.amountCents)} · ${bucket.count} ${noun}`];
  for (const tag of bucket.tags) {
    lines.push(`${tag.tag} · ${tag.count} · ${formatEuros(tag.amountCents)}`);
  }
  if (bucket.untaggedCount > 0) {
    lines.push(`untagged · ${bucket.untaggedCount} · ${formatEuros(bucket.untaggedCents)}`);
  }
  if (tagsOverlap(bucket)) {
    lines.push("Tags overlap.");
  }
  return lines;
}

/** Axis label. The year is repeated only when the window crosses one. */
export function axisLabel(bucket: ChartBucket, unit: BucketUnit, showYear: boolean): string {
  if (unit === "month") {
    const month = MONTHS[Number(bucket.from.slice(5, 7)) - 1];
    return showYear ? `${month} ${bucket.from.slice(0, 4)}` : month;
  }
  return dayLabel(bucket.from, showYear);
}
