import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "./env";
import worker, { MAX_BODY_BYTES } from "./index";
import { LOG_SCHEMA } from "./turbopuffer";

const TOKEN = "ingest-secret";
const SCRIPT_VERSION = "3f1c2b4a-5d6e-4789-a012-3456789abcde";
const INVOCATION = "38cf37f873b6698e5c52661b03132f47";
const RAY = "a64218c1ca5a88dc";

function env(overrides: Partial<Env> = {}): Env {
  return {
    INGEST_TOKEN: TOKEN,
    TURBOPUFFER_API_KEY: "write-key",
    TURBOPUFFER_REGION: "gcp-europe-west1",
    TURBOPUFFER_NAMESPACE: "worker-logs",
    RETENTION_DAYS: "30",
    ...overrides,
  };
}

function attr(key: string, value: Record<string, unknown>) {
  return { key, value };
}

function page404Export(): unknown {
  return {
    resourceLogs: [
      {
        resource: {
          attributes: [
            attr("cloudflare.colo", { stringValue: "PDX" }),
            attr("faas.invoked_region", { stringValue: "WNAM" }),
            attr("cloudflare.script_name", { stringValue: "page-404" }),
            attr("service.name", { stringValue: "page-404" }),
            attr("cloudflare.script_version.id", { stringValue: SCRIPT_VERSION }),
          ],
        },
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: "1796295931196000000",
                severityNumber: 9,
                traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
                body: {
                  stringValue:
                    "GET https://oct-5.tobys.cloud/this-path-does-not-exist?token=REDACTED",
                },
                attributes: [
                  attr("cloudflare.handler_type", { stringValue: "fetch" }),
                  attr("faas.invocation_id", { stringValue: INVOCATION }),
                  attr("cloudflare.ray_id", { stringValue: RAY }),
                  attr("faas.trigger", { stringValue: "http" }),
                  attr("url.full", {
                    stringValue: "https://oct-5.tobys.cloud/this-path-does-not-exist?token=REDACTED",
                  }),
                  attr("url.path", { stringValue: "/this-path-does-not-exist" }),
                  attr("url.query", { stringValue: "token=REDACTED" }),
                  attr("http.request.method", { stringValue: "GET" }),
                  attr("http.response.status_code", { intValue: "404" }),
                  attr("http.request.header.accept", { stringValue: "text/html" }),
                  attr("user_agent.original", { stringValue: "Mozilla/5.0" }),
                  attr("cloudflare.verified_bot_category", { stringValue: "" }),
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function gzipJson(value: unknown): Promise<Uint8Array> {
  const stream = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function post(body: BodyInit, token: string | undefined = TOKEN, headers: HeadersInit = {}): Promise<Response> {
  const requestHeaders = new Headers(headers);
  if (token !== undefined) requestHeaders.set("authorization", `Bearer ${token}`);
  if (!requestHeaders.has("content-type")) requestHeaders.set("content-type", "application/json");
  return worker.fetch(
    new Request("https://logs-ingest.tobys.cloud/v1/logs", {
      method: "POST",
      headers: requestHeaders,
      body,
    }),
    env(),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /v1/logs", () => {
  it("rejects a missing or wrong bearer", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("turbopuffer should not be called");
    });
    vi.stubGlobal("fetch", fetchMock);

    const missing = await worker.fetch(
      new Request("https://logs-ingest.tobys.cloud/v1/logs", {
        method: "POST",
        body: JSON.stringify({ resourceLogs: [] }),
      }),
      env(),
    );
    expect(missing.status).toBe(401);

    const wrong = await post(JSON.stringify({ resourceLogs: [] }), "nope");
    expect(wrong.status).toBe(401);

    const otherScheme = await worker.fetch(
      new Request("https://logs-ingest.tobys.cloud/v1/logs", {
        method: "POST",
        headers: { authorization: `Token ${TOKEN}` },
        body: JSON.stringify({ resourceLogs: [] }),
      }),
      env(),
    );
    expect(otherScheme.status).toBe(401);

    const unconfigured = await worker.fetch(
      new Request("https://logs-ingest.tobys.cloud/v1/logs", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ resourceLogs: [] }),
      }),
      env({ INGEST_TOKEN: "" }),
    );
    expect(unconfigured.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 200 for an empty export without writing", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("turbopuffer should not be called");
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await post(JSON.stringify({ resourceLogs: [] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 404 for any other route", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("turbopuffer should not be called");
    });
    vi.stubGlobal("fetch", fetchMock);
    for (const url of [
      "https://logs-ingest.tobys.cloud/v1/logs",
      "https://logs-ingest.tobys.cloud/",
      "https://logs-ingest.tobys.cloud/v1/logs/extra",
    ]) {
      const method = url.endsWith("/v1/logs") ? "GET" : "POST";
      const res = await worker.fetch(new Request(url, { method, body: method === "POST" ? "{}" : undefined }), env());
      expect(res.status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a body over 2 MiB", async () => {
    expect(MAX_BODY_BYTES).toBe(2 * 1024 * 1024);
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("turbopuffer should not be called");
    });
    vi.stubGlobal("fetch", fetchMock);

    const chunk = new Uint8Array(64 * 1024);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > MAX_BODY_BYTES) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
        sent += chunk.byteLength;
      },
    });
    const res = await worker.fetch(
      new Request("https://logs-ingest.tobys.cloud/v1/logs", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: stream,
        duplex: "half",
      } as RequestInit),
      env(),
    );
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();

    const exact = await post(" ".repeat(MAX_BODY_BYTES));
    expect(exact.status).toBe(400);

    const fakeGzip = await post(new Uint8Array([0x1f, 0x8b, 0x00, 0x00]));
    expect(fakeGzip.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps a plain JSON page-404 export into one upsert", async () => {
    await expectMapped(JSON.stringify(page404Export()));
  });

  it("maps a gzip export sent as application/json", async () => {
    const gzipped = await gzipJson(page404Export());
    expect(gzipped[0]).toBe(0x1f);
    expect(gzipped[1]).toBe(0x8b);
    await expectMapped(gzipped);
  });

  it("returns 502 when turbopuffer rejects the write", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response("unavailable", { status: 503 })),
    );
    const res = await post(JSON.stringify(page404Export()));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "write failed" });
  });

  it("returns 502 when the turbopuffer request throws", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        throw new Error("network");
      }),
    );
    const failed = await post(JSON.stringify(page404Export()));
    expect(failed.status).toBe(502);

    const unconfigured = await worker.fetch(
      new Request("https://logs-ingest.tobys.cloud/v1/logs", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify(page404Export()),
      }),
      env({ TURBOPUFFER_API_KEY: "" }),
    );
    expect(unconfigured.status).toBe(502);
  });

  it("drops logs-ingest records and writes the rest", async () => {
    const self = page404Export() as {
      resourceLogs: { resource: { attributes: { key: string; value: { stringValue: string } }[] } }[];
    };
    for (const entry of self.resourceLogs[0].resource.attributes) {
      if (entry.key === "cloudflare.script_name" || entry.key === "service.name") {
        entry.value = { stringValue: "logs-ingest" };
      }
    }
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("turbopuffer should not be called");
    });
    vi.stubGlobal("fetch", fetchMock);
    const onlySelf = await post(JSON.stringify(self));
    expect(onlySelf.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();

    const mixed = {
      resourceLogs: [self.resourceLogs[0], (page404Export() as { resourceLogs: unknown[] }).resourceLogs[0]],
    };
    const calls: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        calls.push(JSON.parse(String(init?.body)));
        return jsonResponse({ rows_affected: 1 });
      }),
    );
    const res = await post(JSON.stringify(mixed));
    expect(res.status).toBe(200);
    const written = calls[0] as { upsert_rows: { service?: string }[] };
    expect(written.upsert_rows).toHaveLength(1);
    expect(written.upsert_rows[0].service).toBe("page-404");
  });

  it("scrubs secrets, headers, and client IPs before writing", async () => {
    const payload = {
      resourceLogs: [
        {
          resource: {
            attributes: [
              attr("cloudflare.script_name", { stringValue: "page-404" }),
              attr("cloudflare.asn", { intValue: 13335 }),
              attr("cloudflare.geo.city", { stringValue: "Portland" }),
              attr("client.address", { stringValue: "198.51.100.23" }),
              attr("network.client.ip", { stringValue: "2001:db8::1" }),
            ],
          },
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: "1796295931196000000",
                  severityNumber: 17,
                  body: {
                    stringValue:
                      "GET https://oct-5.tobys.cloud/path?token=s3cret&x=1 user@example.com tpuf_abcDEF123 Bearer super-secret eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature from 203.0.113.42",
                  },
                  attributes: [
                    attr("faas.invocation_id", { stringValue: INVOCATION }),
                    attr("url.full", {
                      stringValue: "https://oct-5.tobys.cloud/path?token=s3cret&x=1",
                    }),
                    attr("url.query", { stringValue: "token=s3cret&x=1" }),
                    attr("url.path", { stringValue: "/path" }),
                    attr("http.request.header.accept", { stringValue: "text/html" }),
                    attr("http.request.header.referer", { stringValue: "https://oct-5.tobys.cloud/" }),
                    attr("http.request.header.cookie", { stringValue: "session=supersecret" }),
                    attr("http.request.header.authorization", { stringValue: "Bearer header-secret" }),
                    attr("http.request.header.x-api-key", { stringValue: "tpuf_shouldnotappear" }),
                    attr("http.response.header.set-cookie", { stringValue: "sid=abc" }),
                    attr("http.request.header.cf-ray", { stringValue: "abc123" }),
                    attr("exception.type", { stringValue: "Error" }),
                    attr("exception.message", { stringValue: "boom user@example.com" }),
                    attr("exception.stacktrace", { stringValue: "at fn (203.0.113.8:1)" }),
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    let written = "";
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        written = String(init?.body);
        return jsonResponse({ rows_affected: 1 });
      }),
    );
    const res = await post(JSON.stringify(payload));
    expect(res.status).toBe(200);
    for (const secret of [
      "s3cret",
      "user@example.com",
      "tpuf_abcDEF123",
      "super-secret",
      "eyJhbGciOiJIUzI1NiJ9",
      "203.0.113.42",
      "203.0.113.8",
      "198.51.100.23",
      "2001:db8::1",
      "session=supersecret",
      "header-secret",
      "tpuf_shouldnotappear",
      "sid=abc",
    ]) {
      expect(written).not.toContain(secret);
    }

    const row = (JSON.parse(written) as { upsert_rows: Record<string, unknown>[] }).upsert_rows[0];
    expect(row.message).toBe(
      "GET https://oct-5.tobys.cloud/path?token=REDACTED&x=REDACTED [redacted-email] tpuf_REDACTED Bearer REDACTED REDACTED_JWT from 203.0.113.0",
    );
    expect(row.url).toBe("https://oct-5.tobys.cloud/path?token=REDACTED&x=REDACTED");
    expect(row.query).toBe("token=REDACTED&x=REDACTED");
    expect(row.exception_name).toBe("Error");
    expect(row.exception_message).toBe("boom [redacted-email]");
    expect(row.stack).toBe("at fn (203.0.113.0:1)");
    expect(row.level).toBe("error");
    const attrs = JSON.parse(String(row.attrs_json)) as Record<string, unknown>;
    expect(attrs["http.request.header.accept"]).toBe("text/html");
    expect(attrs["http.request.header.referer"]).toBe("https://oct-5.tobys.cloud/");
    expect(attrs["http.request.header.cf-ray"]).toBe("abc123");
    expect(attrs["cloudflare.asn"]).toBe(13335);
    expect(attrs["cloudflare.geo.city"]).toBe("Portland");
    expect(attrs["client.address"]).toBe("198.51.100.0");
    expect(attrs["network.client.ip"]).toMatch(/^ip_[0-9a-f]{12}$/);
    expect(attrs).not.toHaveProperty("http.request.header.cookie");
    expect(attrs).not.toHaveProperty("http.request.header.authorization");
    expect(attrs).not.toHaveProperty("http.request.header.x-api-key");
    expect(attrs).not.toHaveProperty("http.response.header.set-cookie");
    expect(written).not.toContain("outcome");
    expect(written).not.toContain("cpu_ms");
  });
});

async function expectMapped(body: BodyInit): Promise<void> {
  let captured: { url: string; init: RequestInit | undefined } | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      captured = { url: String(input), init };
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer write-key");
      return jsonResponse({ rows_affected: 1 });
    }),
  );
  const res = await post(body);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({});
  expect(captured?.url).toBe("https://gcp-europe-west1.turbopuffer.com/v2/namespaces/worker-logs");
  const written = JSON.parse(String(captured?.init?.body)) as {
    upsert_rows: Record<string, unknown>[];
    schema: typeof LOG_SCHEMA;
  };
  expect(written.upsert_rows).toHaveLength(1);
  const row = written.upsert_rows[0];
  expect(row).toMatchObject({
    id: `${INVOCATION}:0`,
    timestamp: "2026-12-03T11:05:31.196Z",
    service: "page-404",
    level: "info",
    event_type: "http",
    method: "GET",
    path: "/this-path-does-not-exist",
    status: 404,
    colo: "PDX",
    ray_id: RAY,
    trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
    message: "GET https://oct-5.tobys.cloud/this-path-does-not-exist?token=REDACTED",
    url: "https://oct-5.tobys.cloud/this-path-does-not-exist?token=REDACTED",
    query: "token=REDACTED",
  });
  expect(row).not.toHaveProperty("exception_name");
  expect(row).not.toHaveProperty("outcome");
  expect(row).not.toHaveProperty("cpu_ms");
  expect(JSON.parse(String(row.attrs_json))).toEqual({
    "cloudflare.handler_type": "fetch",
    "cloudflare.script_version.id": SCRIPT_VERSION,
    "cloudflare.verified_bot_category": "",
    "faas.invocation_id": INVOCATION,
    "faas.invoked_region": "WNAM",
    "http.request.header.accept": "text/html",
    "user_agent.original": "Mozilla/5.0",
  });
  expect(new TextEncoder().encode(String(row.id)).byteLength).toBeLessThan(64);
  expect(written.schema).toEqual(LOG_SCHEMA);
  expect(written.schema.message).toEqual({
    type: "string",
    full_text_search: true,
    filterable: false,
  });
  expect(written.schema.exception_name).toEqual({
    type: "string",
    full_text_search: true,
    filterable: false,
  });
  expect(written.schema.exception_message).toEqual({
    type: "string",
    full_text_search: true,
    filterable: false,
  });
  expect(written.schema.stack).toEqual({ type: "string", filterable: false });
  expect(written.schema.url.filterable).toBe(false);
  expect(written.schema.query.filterable).toBe(false);
  expect(written.schema.attrs_json.filterable).toBe(false);
  expect(written.schema.timestamp).toEqual({ type: "datetime", filterable: true });
  expect(written.schema.service.filterable).toBe(true);
}

describe("retention", () => {
  it("deletes rows older than RETENTION_DAYS", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-03T03:00:00.000Z"));
    let captured: { url: string; body: unknown } | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        captured = { url: String(input), body: JSON.parse(String(init?.body)) };
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer write-key");
        return jsonResponse({ rows_deleted: 3 });
      }),
    );
    await worker.scheduled({} as ScheduledController, env());
    expect(captured).toEqual({
      url: "https://gcp-europe-west1.turbopuffer.com/v2/namespaces/worker-logs",
      body: {
        delete_by_filter: ["timestamp", "Lt", "2026-11-03T03:00:00.000Z"],
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        captured = { url: "", body: JSON.parse(String(init?.body)) };
        return jsonResponse({});
      }),
    );
    await worker.scheduled({} as ScheduledController, env({ RETENTION_DAYS: "7" }));
    expect(captured?.body).toEqual({
      delete_by_filter: ["timestamp", "Lt", "2026-11-26T03:00:00.000Z"],
    });
  });

  it("treats a missing namespace as an empty delete and fails closed on write errors", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => new Response("missing", { status: 404 })));
    await worker.scheduled({} as ScheduledController, env());

    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => new Response("nope", { status: 500 })));
    await expect(worker.scheduled({} as ScheduledController, env())).rejects.toThrow(/turbopuffer 500/);
  });
});
