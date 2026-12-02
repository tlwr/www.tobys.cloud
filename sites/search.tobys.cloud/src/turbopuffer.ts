import type { Document } from "./documents";
import { configured, type TurbopufferEnv } from "./env";

export type SearchHit = {
  id: string;
  title: string;
  url: string;
  excerpt: string;
  score: number;
};

export class TurbopufferError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "TurbopufferError";
    this.status = status;
  }
}

const REGION_RX = /^[a-z0-9-]+$/;

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function endpoint(env: TurbopufferEnv, suffix: string): string {
  const region = env.TURBOPUFFER_REGION;
  const namespace = env.TURBOPUFFER_NAMESPACE;
  if (!REGION_RX.test(region) || !REGION_RX.test(namespace)) {
    throw new TurbopufferError(0, "turbopuffer region or namespace is not configured");
  }
  return `https://${region}.turbopuffer.com/v2/namespaces/${namespace}${suffix}`;
}

async function post(
  env: TurbopufferEnv,
  suffix: string,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<{ status: number; json: unknown }> {
  const key = configured(env.TURBOPUFFER_API_KEY);
  if (!key) {
    throw new TurbopufferError(0, "turbopuffer api key is not configured");
  }
  const response = await fetchImpl(endpoint(env, suffix), {
    method: "POST",
    redirect: "manual",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status === 404) {
    return { status: 404, json: null };
  }
  if (!response.ok) {
    console.error(
      JSON.stringify({
        message: "turbopuffer error",
        status: response.status,
        body: text.slice(0, 300),
      }),
    );
    throw new TurbopufferError(response.status, `turbopuffer ${response.status}`);
  }
  if (!text) {
    return { status: response.status, json: null };
  }
  try {
    return { status: response.status, json: JSON.parse(text) as unknown };
  } catch {
    throw new TurbopufferError(response.status, "turbopuffer returned invalid json");
  }
}

const SCHEMA = {
  id: "string",
  title: { type: "string", full_text_search: true, filterable: false },
  text: { type: "string", full_text_search: true, filterable: false },
  url: { type: "string", filterable: false },
  site: { type: "string" },
  excerpt: { type: "string", filterable: false },
};

export async function searchDocuments(
  env: TurbopufferEnv,
  query: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SearchHit[]> {
  const result = await post(
    env,
    "/query",
    {
      rank_by: [
        "Sum",
        [
          ["Product", 3, ["title", "BM25", query]],
          ["text", "BM25", query],
        ],
      ],
      top_k: 20,
      include_attributes: ["title", "url", "excerpt", "site"],
    },
    fetchImpl,
  );
  if (result.status === 404) {
    return [];
  }
  if (!isRow(result.json) || !Array.isArray(result.json.rows)) {
    throw new TurbopufferError(result.status, "turbopuffer query had no rows");
  }
  const hits: SearchHit[] = [];
  for (const row of result.json.rows) {
    if (!isRow(row) || (typeof row.id !== "string" && typeof row.id !== "number")) {
      continue;
    }
    hits.push({
      id: String(row.id),
      title: typeof row.title === "string" ? row.title : String(row.id),
      url: typeof row.url === "string" ? row.url : "",
      excerpt: typeof row.excerpt === "string" ? row.excerpt : "",
      score: typeof row.$dist === "number" ? row.$dist : 0,
    });
  }
  return hits;
}

export async function listIndexedIds(
  env: TurbopufferEnv,
  site: string,
  fetchImpl: typeof fetch,
): Promise<string[] | null> {
  const result = await post(
    env,
    "/query",
    {
      rank_by: ["id", "asc"],
      top_k: 1000,
      filters: ["site", "Eq", site],
    },
    fetchImpl,
  );
  if (result.status === 404) {
    return [];
  }
  if (!isRow(result.json) || !Array.isArray(result.json.rows)) {
    return null;
  }
  if (result.json.rows.length >= 1000) {
    return null;
  }
  const ids: string[] = [];
  for (const row of result.json.rows) {
    if (isRow(row) && (typeof row.id === "string" || typeof row.id === "number")) {
      ids.push(String(row.id));
    }
  }
  return ids;
}

export async function writeDocuments(
  env: TurbopufferEnv,
  documents: Document[],
  deleteIds: string[],
  fetchImpl: typeof fetch,
): Promise<void> {
  const body: {
    upsert_rows: Document[];
    deletes?: string[];
    schema: typeof SCHEMA;
  } = {
    upsert_rows: documents,
    schema: SCHEMA,
  };
  if (deleteIds.length > 0) {
    body.deletes = deleteIds;
  }
  const result = await post(env, "", body, fetchImpl);
  if (result.status === 404) {
    throw new TurbopufferError(404, "turbopuffer rejected the write");
  }
}
