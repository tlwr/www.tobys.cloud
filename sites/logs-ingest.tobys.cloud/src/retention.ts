const DAY_MS = 24 * 60 * 60 * 1000;

/** `timestamp < now - retention`. Datetime values are ISO 8601. */
export function retentionFilter(nowMs: number, days: number): ["timestamp", "Lt", string] {
  const cutoff = new Date(nowMs - days * DAY_MS).toISOString();
  return ["timestamp", "Lt", cutoff];
}
