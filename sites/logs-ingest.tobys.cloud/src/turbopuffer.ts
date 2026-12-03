import { configured, type TurbopufferEnv } from "./env";

export class TurbopufferError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "TurbopufferError";
    this.status = status;
  }
}

const REGION_RX = /^[a-z0-9-]+$/;

/**
 * BM25 on the message and exception text. Those fields are not filterable.
 * url, query, stack, and attrs_json are stored only.
 * The remaining columns are filterable. timestamp is a datetime so retention
 * can delete with `Lt`.
 */
export const LOG_SCHEMA = {
  id: "string",
  timestamp: { type: "datetime", filterable: true },
  service: { type: "string", filterable: true },
  level: { type: "string", filterable: true },
  event_type: { type: "string", filterable: true },
  method: { type: "string", filterable: true },
  path: { type: "string", filterable: true },
  status: { type: "int", filterable: true },
  colo: { type: "string", filterable: true },
  ray_id: { type: "string", filterable: true },
  trace_id: { type: "string", filterable: true },
  message: { type: "string", full_text_search: true, filterable: false },
  exception_name: { type: "string", full_text_search: true, filterable: false },
  exception_message: { type: "string", full_text_search: true, filterable: false },
  stack: { type: "string", filterable: false },
  url: { type: "string", filterable: false },
  query: { type: "string", filterable: false },
  attrs_json: { type: "string", filterable: false },
};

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

export async function upsertLogs(
  env: TurbopufferEnv,
  rows: Record<string, unknown>[],
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const result = await post(
    env,
    "",
    {
      upsert_rows: rows,
      schema: LOG_SCHEMA,
    },
    fetchImpl,
  );
  if (result.status === 404) {
    throw new TurbopufferError(404, "turbopuffer rejected the write");
  }
}

export async function deleteByFilter(
  env: TurbopufferEnv,
  filter: ["timestamp", "Lt", string],
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  // A missing namespace has nothing to delete.
  await post(env, "", { delete_by_filter: filter }, fetchImpl);
}
