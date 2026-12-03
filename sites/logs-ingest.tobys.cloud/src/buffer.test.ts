import { afterEach, describe, expect, it, vi } from "vitest";
import { BATCH_SIZE, FLUSH_DELAY_MS, LogBuffer } from "./buffer";
import type { Env } from "./env";
import { LOG_SCHEMA } from "./turbopuffer";

type Stored = { seq: number; docId: string; row: string };

class FakeSql {
  rows: Stored[] = [];
  private next = 1;

  exec(query: string, ...bindings: unknown[]) {
    const text = query.replace(/\s+/g, " ").trim();
    if (text.startsWith("CREATE")) return cursor([]);
    if (text.startsWith("INSERT")) {
      const [docId, row] = bindings as [string, string];
      const existing = this.rows.find((entry) => entry.docId === docId);
      if (existing) existing.row = row;
      else this.rows.push({ seq: this.next++, docId, row });
      return cursor([]);
    }
    if (text.startsWith("SELECT COUNT")) return cursor([{ n: this.rows.length }]);
    if (text.startsWith("SELECT seq")) {
      const limit = bindings[0] as number;
      const selected = [...this.rows].sort((a, b) => a.seq - b.seq).slice(0, limit);
      return cursor(selected.map((entry) => ({ seq: entry.seq, doc_id: entry.docId, row: entry.row })));
    }
    if (text.startsWith("DELETE")) {
      const through = bindings[0] as number;
      this.rows = this.rows.filter((entry) => entry.seq > through);
      return cursor([]);
    }
    throw new Error(`unexpected sql: ${text}`);
  }
}

function cursor(rows: Record<string, unknown>[]) {
  return {
    toArray: () => rows,
    one: () => {
      if (rows.length !== 1) throw new Error(`expected one row, got ${rows.length}`);
      return rows[0];
    },
  };
}

function createBuffer(overrides: Partial<Env> = {}) {
  const sql = new FakeSql();
  let alarm: number | null = null;
  const ctx = {
    storage: {
      sql,
      transactionSync<T>(run: () => T): T {
        return run();
      },
      getAlarm: async () => alarm,
      setAlarm: async (time: number) => {
        alarm = time;
      },
      deleteAlarm: async () => {
        alarm = null;
      },
    },
    blockConcurrencyWhile: async (run: () => Promise<void>) => {
      await run();
    },
  };
  const env = {
    TURBOPUFFER_API_KEY: "write-key",
    TURBOPUFFER_REGION: "gcp-europe-west1",
    TURBOPUFFER_NAMESPACE: "worker-logs",
    LOG_BUFFER: {} as Env["LOG_BUFFER"],
    ...overrides,
  } as Env;
  return {
    buffer: new LogBuffer(ctx as unknown as DurableObjectState, env),
    sql,
    alarm: () => alarm,
  };
}

function row(id: string, message = "hello"): Record<string, unknown> {
  return { id, timestamp: "2026-12-03T11:05:31.196Z", service: "page-404", message };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("log buffer", () => {
  it("holds a partial batch and flushes it from the alarm", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const writes: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        writes.push({ url: String(input), body: JSON.parse(String(init?.body)) });
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer write-key");
        return jsonResponse({ rows_affected: 1 });
      }),
    );
    const { buffer, sql, alarm } = createBuffer();
    await buffer.enqueue([row("a", "one")]);
    expect(writes).toHaveLength(0);
    expect(sql.rows).toHaveLength(1);
    expect(alarm()).toBe(1_000 + FLUSH_DELAY_MS);

    await buffer.enqueue([row("a", "two")]);
    expect(writes).toHaveLength(0);
    expect(sql.rows).toHaveLength(1);
    expect(alarm()).toBe(1_000 + FLUSH_DELAY_MS);

    await buffer.alarm();
    expect(sql.rows).toHaveLength(0);
    expect(alarm()).toBeNull();
    expect(writes).toHaveLength(1);
    const written = writes[0] as { url: string; body: { upsert_rows: { message: string }[]; schema: typeof LOG_SCHEMA } };
    expect(written.url).toBe("https://gcp-europe-west1.turbopuffer.com/v2/namespaces/worker-logs");
    expect(written.body.upsert_rows).toEqual([row("a", "two")]);
    expect(written.body.schema).toEqual(LOG_SCHEMA);
    expect(written.body.schema.message).toEqual({
      type: "string",
      full_text_search: true,
      filterable: false,
    });
    expect(written.body.schema.timestamp).toEqual({ type: "datetime", filterable: true });
    expect(written.body.schema.stack.filterable).toBe(false);
  });

  it("flushes a full batch immediately and keeps going when more rows are waiting", async () => {
    const sizes: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as { upsert_rows: unknown[] };
        sizes.push(body.upsert_rows.length);
        return jsonResponse({ rows_affected: body.upsert_rows.length });
      }),
    );
    const { buffer, sql, alarm } = createBuffer();
    const rows = Array.from({ length: BATCH_SIZE + 1 }, (_, index) => row(`id-${index}`));
    await buffer.enqueue(rows);
    expect(sizes).toEqual([BATCH_SIZE, 1]);
    expect(sql.rows).toHaveLength(0);
    expect(alarm()).toBeNull();
  });

  it("keeps the rows when turbopuffer fails and retries the same batch", async () => {
    let fail = true;
    const sizes: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as { upsert_rows: { id: string }[] };
        sizes.push(body.upsert_rows.length);
        if (fail) return new Response("unavailable", { status: 503 });
        return jsonResponse({ rows_affected: body.upsert_rows.length });
      }),
    );
    const { buffer, sql, alarm } = createBuffer();
    const rows = Array.from({ length: BATCH_SIZE }, (_, index) => row(`id-${index}`));
    await expect(buffer.enqueue(rows)).rejects.toThrow(/turbopuffer 503/);
    expect(sql.rows).toHaveLength(BATCH_SIZE);
    expect(alarm()).not.toBeNull();
    expect(sizes).toEqual([BATCH_SIZE]);

    fail = false;
    await buffer.alarm();
    expect(sql.rows).toHaveLength(0);
    expect(alarm()).toBeNull();
    expect(sizes).toEqual([BATCH_SIZE, BATCH_SIZE]);
  });

  it("fails the flush when the api key is missing and leaves the rows stored", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    const { buffer, sql } = createBuffer({ TURBOPUFFER_API_KEY: "" });
    const rows = Array.from({ length: BATCH_SIZE }, (_, index) => row(`id-${index}`));
    await expect(buffer.enqueue(rows)).rejects.toThrow(/api key/);
    expect(sql.rows).toHaveLength(BATCH_SIZE);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
