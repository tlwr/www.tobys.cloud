/** Log message cap. About 8 KiB. */
export const MESSAGE_MAX_BYTES = 8 * 1024;

/** Turbopuffer filterable strings must stay under 4 KiB. */
export const FILTERABLE_MAX_BYTES = 4 * 1024 - 1;

/** Non-filterable text other than the message and the stack. */
export const TEXT_MAX_BYTES = 8 * 1024;

export const STACK_MAX_BYTES = 16 * 1024;

export const ATTRS_MAX_BYTES = 16 * 1024;

const HEADER_ALLOW = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "content-type",
  "referer",
  "referrer",
  "cf-ray",
]);

const IP_KEYS = new Set([
  "client.address",
  "client.ip",
  "network.client.ip",
  "network.peer.address",
  "source.address",
  "http.client_ip",
  "net.peer.ip",
  "net.sock.peer.addr",
]);

const IPV4 =
  /(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function capUtf8(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).byteLength <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encoder.encode(value.slice(0, mid)).byteLength <= maxBytes) low = mid;
    else high = mid - 1;
  }
  let out = value.slice(0, low);
  if (out.length > 0) {
    const last = out.charCodeAt(out.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  }
  return out;
}

async function sha256Hex(value: string, chars: number): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, chars);
}

function truncateIpv4(ip: string): string {
  const parts = ip.split(".");
  parts[3] = "0";
  return parts.join(".");
}

function isIpv6(value: string): boolean {
  if (!value.includes(":") || value.includes(":::")) return false;
  const zoneStripped = value.split("%")[0] ?? "";
  const halves = zoneStripped.split("::");
  if (halves.length > 2) return false;
  const groups = zoneStripped.split(":");
  if (groups.length > 8) return false;
  if (halves.length === 1 && groups.length !== 8) return false;
  return groups.every((group) => group === "" || /^[0-9a-fA-F]{1,4}$/.test(group));
}

function redactQueryPairs(text: string): string {
  return text.replace(/([?&])([^=&\s#]+)=([^&#\s]*)/g, "$1$2=REDACTED");
}

function redactSecrets(text: string): string {
  return text
    .replace(/tpuf_[A-Za-z0-9]+/g, "tpuf_REDACTED")
    .replace(/Bearer\s+\S+/gi, "Bearer REDACTED")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "REDACTED_JWT")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted-email]");
}

async function redactIps(text: string): Promise<string> {
  const v4 = text.replace(
    new RegExp(`\\b${IPV4.source}\\b`, "g"),
    (ip) => truncateIpv4(ip),
  );
  const matches = v4.match(/[0-9a-fA-F:]{2,}/g) ?? [];
  let out = v4;
  const seen = new Map<string, string>();
  for (const candidate of matches) {
    if (!isIpv6(candidate) || seen.has(candidate)) continue;
    seen.set(candidate, `ip_${await sha256Hex(candidate.toLowerCase(), 12)}`);
  }
  for (const [ip, replacement] of seen) {
    out = out.split(ip).join(replacement);
  }
  return out;
}

/** Redact query values, secret-shaped tokens, emails, and client IPs. */
export async function scrubText(text: string): Promise<string> {
  return redactIps(redactSecrets(redactQueryPairs(text)));
}

export async function scrubQuery(value: string): Promise<string> {
  if (!value) return value;
  const marked = value.startsWith("?");
  const scrubbed = await scrubText(marked ? value : `?${value}`);
  return marked ? scrubbed : scrubbed.replace(/^\?/, "");
}

export function headerAttributeName(key: string): string | undefined {
  const match = /^(?:http\.request|http\.response)\.header\.(.+)$/i.exec(key);
  return match ? match[1].toLowerCase() : undefined;
}

/** Non-header keys pass. Header keys pass only when the name is allowlisted. */
export function isAllowedHeaderAttribute(key: string): boolean {
  const name = headerAttributeName(key);
  if (name === undefined) return true;
  return HEADER_ALLOW.has(name);
}

export function isClientIpKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (IP_KEYS.has(lower)) return true;
  return (
    lower.endsWith(".client.address") ||
    lower.endsWith(".client.ip") ||
    lower.endsWith("client_ip") ||
    lower.endsWith(".peer.address")
  );
}

/** Truncate an IPv4 client address (/24). Hash anything else stored as a client IP. */
export async function scrubClientIp(value: string): Promise<string> {
  const trimmed = value.trim();
  if (new RegExp(`^${IPV4.source}$`).test(trimmed)) return truncateIpv4(trimmed);
  return `ip_${await sha256Hex(trimmed.toLowerCase(), 12)}`;
}

export async function scrubAttribute(key: string, value: unknown): Promise<unknown> {
  if (typeof value === "string") {
    if (isClientIpKey(key)) return scrubClientIp(value);
    return capUtf8(await scrubText(value), TEXT_MAX_BYTES);
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const entry of value) out.push(await scrubAttribute(key, entry));
    return out;
  }
  if (isObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [child, childValue] of Object.entries(value)) {
      if (!isAllowedHeaderAttribute(child)) continue;
      const scrubbed = await scrubAttribute(child, childValue);
      if (scrubbed !== undefined) out[child] = scrubbed;
    }
    return out;
  }
  return undefined;
}

export function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (!isObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key]);
  return out;
}

export function fitJson(value: Record<string, unknown>, maxBytes: number): string | undefined {
  const keys = Object.keys(value).sort();
  if (keys.length === 0) return undefined;
  const encoder = new TextEncoder();
  const render = (use: string[]): string => {
    const ordered: Record<string, unknown> = {};
    for (const key of use) ordered[key] = value[key];
    return JSON.stringify(ordered);
  };
  let json = render(keys);
  if (encoder.encode(json).byteLength <= maxBytes) return json;
  const kept = [...keys];
  while (kept.length > 1) {
    kept.pop();
    json = render(kept);
    if (encoder.encode(json).byteLength <= maxBytes) return json;
  }
  const only = kept[0];
  if (!only) return undefined;
  const shrunk: Record<string, unknown> = {};
  const sole = value[only];
  shrunk[only] = typeof sole === "string" ? capUtf8(sole, Math.max(0, maxBytes - only.length - 16)) : sole;
  json = JSON.stringify(shrunk);
  if (encoder.encode(json).byteLength <= maxBytes) return json;
  return undefined;
}
