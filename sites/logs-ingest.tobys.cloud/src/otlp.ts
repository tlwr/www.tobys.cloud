import { SELF_SERVICE } from "./env";
import {
  ATTRS_MAX_BYTES,
  FILTERABLE_MAX_BYTES,
  MESSAGE_MAX_BYTES,
  STACK_MAX_BYTES,
  TEXT_MAX_BYTES,
  capUtf8,
  fitJson,
  isAllowedHeaderAttribute,
  scrubAttribute,
  scrubQuery,
  scrubText,
  sortValue,
} from "./scrub";

/** Turbopuffer document ids are at most 64 bytes. Stay under that. */
const MAX_ID_BYTES = 63;

const COLUMN_KEYS = new Set([
  "cloudflare.script_name",
  "service.name",
  "faas.trigger",
  "http.request.method",
  "url.path",
  "http.response.status_code",
  "cloudflare.colo",
  "cloudflare.ray_id",
  "url.full",
  "url.query",
  "exception.type",
  "exception.message",
  "exception.stacktrace",
  "cloudflare.invocation.sequence.number",
]);

export class PayloadError extends Error {
  constructor() {
    super("bad request");
    this.name = "PayloadError";
  }
}

export type LogRow = {
  id: string;
  timestamp: string;
  service?: string;
  level?: string;
  event_type?: string;
  method?: string;
  path?: string;
  status?: number;
  colo?: string;
  ray_id?: string;
  trace_id?: string;
  message?: string;
  exception_name?: string;
  exception_message?: string;
  stack?: string;
  url?: string;
  query?: string;
  attrs_json?: string;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unwrap(value: unknown): unknown {
  if (!isObject(value)) return undefined;
  if ("stringValue" in value) {
    return typeof value.stringValue === "string" ? value.stringValue : undefined;
  }
  if ("boolValue" in value) {
    return typeof value.boolValue === "boolean" ? value.boolValue : undefined;
  }
  if ("intValue" in value) {
    const raw = value.intValue;
    if (typeof raw === "number" && Number.isInteger(raw)) return raw;
    if (typeof raw === "string" && /^-?\d+$/.test(raw)) {
      const parsed = Number(raw);
      return Number.isSafeInteger(parsed) ? parsed : raw;
    }
    return undefined;
  }
  if ("doubleValue" in value) {
    return typeof value.doubleValue === "number" && Number.isFinite(value.doubleValue)
      ? value.doubleValue
      : undefined;
  }
  if ("bytesValue" in value && typeof value.bytesValue === "string") return value.bytesValue;
  if ("arrayValue" in value && isObject(value.arrayValue) && Array.isArray(value.arrayValue.values)) {
    return value.arrayValue.values.map(unwrap);
  }
  if ("kvlistValue" in value && isObject(value.kvlistValue)) {
    return attributesToMap(value.kvlistValue.values);
  }
  return undefined;
}

function attributesToMap(list: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(list)) return out;
  for (const entry of list) {
    if (!isObject(entry) || typeof entry.key !== "string") continue;
    const value = unwrap(entry.value);
    if (value !== undefined) out[entry.key] = value;
  }
  return out;
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function asInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return undefined;
}

export function levelFromSeverity(text: unknown, severityNumber: unknown): string | undefined {
  if (typeof text === "string" && text.trim()) return text.trim().toLowerCase();
  const parsed =
    typeof severityNumber === "number"
      ? severityNumber
      : typeof severityNumber === "string" && /^-?\d+$/.test(severityNumber)
        ? Number(severityNumber)
        : Number.NaN;
  if (!Number.isInteger(parsed)) return undefined;
  if (parsed >= 1 && parsed <= 4) return "trace";
  if (parsed >= 5 && parsed <= 8) return "debug";
  if (parsed >= 9 && parsed <= 12) return "info";
  if (parsed >= 13 && parsed <= 16) return "warn";
  if (parsed >= 17 && parsed <= 20) return "error";
  if (parsed >= 21 && parsed <= 24) return "fatal";
  return undefined;
}

/**
 * Nanoseconds as a digit string. A digit string is kept as written.
 * A finite JSON number, or a stringified one, is accepted too; past
 * Number.MAX_SAFE_INTEGER the float has already rounded.
 */
function nanosDigits(value: unknown): string | undefined {
  if (typeof value === "number") return digitsFromFinite(value);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) return trimmed.length <= 20 ? trimmed : undefined;
  if (!/^\d+(\.\d+)?([eE][+-]?\d+)?$/.test(trimmed)) return undefined;
  return digitsFromFinite(Number(trimmed));
}

function digitsFromFinite(value: number): string | undefined {
  if (!Number.isFinite(value) || value < 0) return undefined;
  const whole = Math.trunc(value);
  const text = Number.isSafeInteger(whole) ? String(whole) : whole.toFixed(0);
  if (!/^\d+$/.test(text) || text.length > 20) return undefined;
  return text;
}

/** UTC timestamp from OTLP timeUnixNano / observedTimeUnixNano. */
export function nanosToIso(value: unknown): string | undefined {
  const digits = nanosDigits(value);
  if (!digits) return undefined;
  const msText = digits.length > 6 ? digits.slice(0, -6) : "0";
  if (msText.length > 16) return undefined;
  const ms = Number(msText);
  if (!Number.isSafeInteger(ms)) return undefined;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

function sequenceOf(attrs: Record<string, unknown>, index: number): string {
  const raw = attrs["cloudflare.invocation.sequence.number"];
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return String(raw);
  if (typeof raw === "string" && /^\d+$/.test(raw) && raw.length <= 18) return raw;
  return String(index);
}

async function sha256Hex(value: string, chars: number): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, chars);
}

async function documentId(
  invocationId: string | undefined,
  rayId: string | undefined,
  seq: string,
  fallbackMaterial: string,
): Promise<string> {
  const prefix = invocationId ?? rayId;
  if (prefix) {
    const id = `${prefix}:${seq}`;
    if (new TextEncoder().encode(id).byteLength <= MAX_ID_BYTES) return id;
  }
  return `h_${await sha256Hex(`${prefix ?? ""}\n${seq}\n${fallbackMaterial}`, 32)}`;
}

function bodyString(body: unknown): string | undefined {
  if (typeof body === "string") return body;
  if (isObject(body) && typeof body.stringValue === "string") return body.stringValue;
  return undefined;
}

async function filterable(value: string | undefined): Promise<string | undefined> {
  if (value === undefined) return undefined;
  return capUtf8(await scrubText(value), FILTERABLE_MAX_BYTES);
}

async function storedText(value: string | undefined, maxBytes: number): Promise<string | undefined> {
  if (value === undefined) return undefined;
  return capUtf8(await scrubText(value), maxBytes);
}

function compact(row: LogRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

async function rowFromRecord(
  resourceAttrs: Record<string, unknown>,
  record: Record<string, unknown>,
  index: number,
): Promise<LogRow | undefined> {
  const service =
    nonEmpty(asString(resourceAttrs["cloudflare.script_name"])) ??
    nonEmpty(asString(resourceAttrs["service.name"]));
  if (service === SELF_SERVICE) return undefined;

  const timestamp = nanosToIso(record.timeUnixNano) ?? nanosToIso(record.observedTimeUnixNano);
  if (!timestamp) return undefined;

  const recordAttrs = attributesToMap(record.attributes);
  const merged: Record<string, unknown> = { ...resourceAttrs, ...recordAttrs };
  const message = bodyString(record.body);
  const seq = sequenceOf(merged, index);
  const invocationId = nonEmpty(asString(merged["faas.invocation_id"]));
  const rayId = nonEmpty(asString(merged["cloudflare.ray_id"]));

  const leftovers: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(merged)) {
    if (COLUMN_KEYS.has(key) || !isAllowedHeaderAttribute(key)) continue;
    const scrubbed = await scrubAttribute(key, value);
    if (scrubbed !== undefined) leftovers[key] = scrubbed;
  }
  const sorted = sortValue(leftovers);
  const attrsJson = isObject(sorted) ? fitJson(sorted, ATTRS_MAX_BYTES) : undefined;

  const query = nonEmpty(asString(merged["url.query"]));
  const row: LogRow = {
    id: await documentId(invocationId, rayId, seq, `${timestamp}\n${index}\n${message ?? ""}`),
    timestamp,
    service: await filterable(service),
    level: await filterable(levelFromSeverity(record.severityText, record.severityNumber)),
    event_type: await filterable(
      nonEmpty(asString(merged["faas.trigger"])) ?? nonEmpty(asString(merged["cloudflare.handler_type"])),
    ),
    method: await filterable(nonEmpty(asString(merged["http.request.method"]))),
    path: await filterable(asString(merged["url.path"])),
    status: asInt(merged["http.response.status_code"]),
    colo: await filterable(nonEmpty(asString(merged["cloudflare.colo"]))),
    ray_id: await filterable(rayId),
    trace_id: await filterable(nonEmpty(asString(record.traceId))),
    message: await storedText(message, MESSAGE_MAX_BYTES),
    exception_name: await storedText(nonEmpty(asString(merged["exception.type"])), TEXT_MAX_BYTES),
    exception_message: await storedText(nonEmpty(asString(merged["exception.message"])), TEXT_MAX_BYTES),
    stack: await storedText(nonEmpty(asString(merged["exception.stacktrace"])), STACK_MAX_BYTES),
    url: await storedText(nonEmpty(asString(merged["url.full"])), TEXT_MAX_BYTES),
    query: query === undefined ? undefined : capUtf8(await scrubQuery(query), TEXT_MAX_BYTES),
    attrs_json: attrsJson,
  };
  return row;
}

export async function rowsFromPayload(payload: unknown): Promise<Record<string, unknown>[]> {
  if (!isObject(payload)) throw new PayloadError();
  if (!("resourceLogs" in payload) || payload.resourceLogs == null) return [];
  if (!Array.isArray(payload.resourceLogs)) throw new PayloadError();

  const rows: Record<string, unknown>[] = [];
  let index = 0;
  for (const resourceLog of payload.resourceLogs) {
    if (!isObject(resourceLog)) continue;
    const resource = isObject(resourceLog.resource) ? resourceLog.resource : {};
    const resourceAttrs = attributesToMap(resource.attributes);
    const groups = Array.isArray(resourceLog.scopeLogs) ? resourceLog.scopeLogs : [];
    for (const group of groups) {
      if (!isObject(group) || !Array.isArray(group.logRecords)) continue;
      for (const record of group.logRecords) {
        const current = index;
        index += 1;
        if (!isObject(record)) continue;
        const row = await rowFromRecord(resourceAttrs, record, current);
        if (row) rows.push(compact(row));
      }
    }
  }
  return rows;
}
