/** Flat string map, in the style of Kubernetes labels. */
export type Metadata = Record<string, string>;

/** JSON merge patch: a null value deletes that key. */
export type MetadataPatch = Record<string, string | null>;

export type LabelClause =
  | { op: "eq" | "neq"; key: string; value: string }
  | { op: "exists" | "missing"; key: string };

export const METADATA_ERROR =
  "metadata must be a flat object of string values. Keys follow Kubernetes label rules.";
export const METADATA_PATCH_ERROR =
  "metadata must be a merge patch of string values or null. Keys follow Kubernetes label rules.";
export const SELECTOR_ERROR =
  'selector must be comma-separated label requirements, such as source=synci or synci.io/transaction-id=abc.';

const MAX_KEYS = 32;
const MAX_VALUE = 512;
const MAX_SELECTOR = 16;
const LABEL_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,61}[A-Za-z0-9])?$/;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const SOURCE_KEY = "source";
export const SYNCI_TXN_KEY = "synci.io/transaction-id";
export const SYNCI_ACCOUNT_KEY = "synci.io/account-id";

/** Kubernetes label key: optional DNS prefix, slash, then a name. */
export function parseLabelKey(raw: string): string | null {
  const key = raw.trim();
  if (!key) {
    return null;
  }
  const slash = key.indexOf("/");
  if (slash === -1) {
    return LABEL_NAME.test(key) ? key : null;
  }
  if (key.indexOf("/", slash + 1) !== -1) {
    return null;
  }
  const prefix = key.slice(0, slash);
  const name = key.slice(slash + 1);
  if (!prefix || prefix.length > 253 || !LABEL_NAME.test(name)) {
    return null;
  }
  const labels = prefix.split(".");
  if (labels.some((label) => !DNS_LABEL.test(label))) {
    return null;
  }
  return key;
}

export function emptyMetadata(): Metadata {
  return {};
}

export function copyMetadata(metadata: Metadata | undefined): Metadata {
  return { ...(metadata ?? {}) };
}

export function sortedMetadata(metadata: Metadata): Metadata {
  const out: Metadata = {};
  for (const key of Object.keys(metadata).sort((a, b) => a.localeCompare(b))) {
    out[key] = metadata[key];
  }
  return out;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readValue(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_VALUE) {
    return null;
  }
  return value;
}

/** Validate a full metadata object. Nested values and non-strings are rejected. */
export function parseMetadata(value: unknown): Metadata | null {
  if (value === undefined) {
    return {};
  }
  const object = asObject(value);
  if (!object) {
    return null;
  }
  const keys = Object.keys(object);
  if (keys.length > MAX_KEYS) {
    return null;
  }
  const metadata: Metadata = {};
  for (const raw of keys) {
    const key = parseLabelKey(raw);
    const item = readValue(object[raw]);
    if (!key || item === null) {
      return null;
    }
    metadata[key] = item;
  }
  return sortedMetadata(metadata);
}

/** Validate a merge patch. Null deletes a key. */
export function parseMetadataPatch(value: unknown): MetadataPatch | null {
  const object = asObject(value);
  if (!object) {
    return null;
  }
  const keys = Object.keys(object);
  if (keys.length > MAX_KEYS) {
    return null;
  }
  const patch: MetadataPatch = {};
  for (const raw of keys) {
    const key = parseLabelKey(raw);
    if (!key) {
      return null;
    }
    if (object[raw] === null) {
      patch[key] = null;
      continue;
    }
    const item = readValue(object[raw]);
    if (item === null) {
      return null;
    }
    patch[key] = item;
  }
  return patch;
}

export function applyMetadataPatch(current: Metadata, patch: MetadataPatch): Metadata | null {
  const next = copyMetadata(current);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  if (Object.keys(next).length > MAX_KEYS) {
    return null;
  }
  return sortedMetadata(next);
}

export function metadataJson(metadata: Metadata): string {
  return JSON.stringify(sortedMetadata(metadata));
}

/** Read a stored JSON object. Invalid or missing values become {}. */
export function metadataFromSql(value: unknown): Metadata {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return parseMetadata(value) ?? {};
  }
  if (typeof value !== "string" || value.length === 0) {
    return {};
  }
  try {
    return parseMetadata(JSON.parse(value) as unknown) ?? {};
  } catch {
    return {};
  }
}

/** JSON path for json_extract. Keys are quoted so dots stay literal. */
export function metadataPath(key: string): string {
  return `$."${key.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function sourceTransaction(
  metadata: Metadata,
): { source: string | null; transactionId: string } | null {
  const transactionId = metadata[SYNCI_TXN_KEY];
  if (!transactionId) {
    return null;
  }
  return { source: metadata[SOURCE_KEY] ?? null, transactionId };
}

export function sameSourceTransaction(left: Metadata, right: Metadata): boolean {
  const a = sourceTransaction(left);
  const b = sourceTransaction(right);
  if (!a || !b) {
    return false;
  }
  return a.transactionId === b.transactionId && a.source === b.source;
}

function parseClause(raw: string): LabelClause | null {
  const term = raw.trim();
  if (!term) {
    return null;
  }
  if (term.startsWith("!")) {
    const key = parseLabelKey(term.slice(1));
    return key ? { op: "missing", key } : null;
  }
  const neq = term.indexOf("!=");
  if (neq > 0) {
    const key = parseLabelKey(term.slice(0, neq));
    if (!key) {
      return null;
    }
    return { op: "neq", key, value: term.slice(neq + 2) };
  }
  const eq2 = term.indexOf("==");
  const eq1 = term.indexOf("=");
  const split = eq2 >= 0 ? eq2 : eq1;
  if (split > 0) {
    const key = parseLabelKey(term.slice(0, split));
    if (!key) {
      return null;
    }
    const width = eq2 === split ? 2 : 1;
    return { op: "eq", key, value: term.slice(split + width) };
  }
  const key = parseLabelKey(term);
  return key ? { op: "exists", key } : null;
}

/** Kubernetes equality selector. Comma-separated terms are ANDed. */
export function parseSelector(raw: string): LabelClause[] | null {
  const text = raw.trim();
  if (!text) {
    return [];
  }
  const parts = text.split(",");
  if (parts.length > MAX_SELECTOR) {
    return null;
  }
  const clauses: LabelClause[] = [];
  for (const part of parts) {
    const clause = parseClause(part);
    if (!clause) {
      return null;
    }
    clauses.push(clause);
  }
  return clauses;
}

export function matchesSelector(metadata: Metadata, clauses: readonly LabelClause[] | undefined): boolean {
  if (!clauses || clauses.length === 0) {
    return true;
  }
  for (const clause of clauses) {
    const present = Object.prototype.hasOwnProperty.call(metadata, clause.key);
    const value = present ? metadata[clause.key] : undefined;
    if (clause.op === "exists" && !present) {
      return false;
    }
    if (clause.op === "missing" && present) {
      return false;
    }
    if (clause.op === "eq" && value !== clause.value) {
      return false;
    }
    if (clause.op === "neq" && present && value === clause.value) {
      return false;
    }
  }
  return true;
}
