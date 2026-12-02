import { afterEach, describe, expect, it, vi } from "vitest";
import type { IndexEnv } from "./env";
import worker from "./indexer";

function memoryKv(records: Record<string, string> = {}): KVNamespace {
  const store = new Map(Object.entries(records));
  return {
    get: async (key: string) => store.get(key) ?? null,
    list: async () => ({
      keys: [...store.keys()].map((name) => ({ name })),
      list_complete: true,
      cacheStatus: null,
    }),
    put: async () => {
      throw new Error("indexer must not write posts");
    },
    delete: async () => {
      throw new Error("indexer must not write posts");
    },
  } as unknown as KVNamespace;
}

function env(overrides: Partial<IndexEnv> = {}): IndexEnv {
  return {
    TURBOPUFFER_API_KEY: "mgmt-key",
    TURBOPUFFER_REGION: "gcp-europe-west1",
    TURBOPUFFER_NAMESPACE: "tobys-cloud-documents",
    POSTS: memoryKv(),
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("indexer", () => {
  it("upserts public posts and deletes a stale id", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        calls.push({ url, body });
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer mgmt-key");
        if (url.endsWith("/query")) {
          return jsonResponse({ rows: [{ id: "Hello" }, { id: "Old" }] });
        }
        if (url.endsWith("/tobys-cloud-documents")) {
          return jsonResponse({ rows_upserted: 1, rows_deleted: 1 });
        }
        return new Response("unexpected", { status: 500 });
      }),
    );

    await worker.scheduled(
      {} as ScheduledController,
      env({
        POSTS: memoryKv({
          "posts:index": JSON.stringify({
            posts: [
              { slug: "Hello", visible: true },
              { slug: "Draft", visible: false },
              { slug: "Stale", visible: true },
              { slug: "Missing", visible: true },
            ],
          }),
          Hello: "# Hello there\n\nIndexed body.\n",
          Draft: "# Draft\n\nsecret draft\n",
          Stale: "---\nvisible: false\n---\n# Stale\n\nhidden anyway\n",
        }),
      }),
    );

    const write = calls.find((call) => call.url.endsWith("/tobys-cloud-documents"));
    expect(write?.body).toMatchObject({
      deletes: ["Old"],
      upsert_rows: [
        {
          id: "Hello",
          title: "Hello there",
          url: "https://www.toby.codes/posts/Hello",
          site: "www.toby.codes",
          excerpt: "Indexed body.",
        },
      ],
    });
    const encoded = JSON.stringify(write?.body);
    expect(encoded).not.toContain("secret draft");
    expect(encoded).not.toContain("hidden anyway");
    const schema = (write?.body as { schema: { text: { full_text_search: boolean } } }).schema;
    expect(schema.text.full_text_search).toBe(true);
    expect(calls.every((call) => call.url.includes("turbopuffer.com"))).toBe(true);
  });

  it("scans slug keys when the posts index is missing", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (url.endsWith("/query")) {
          return jsonResponse({ rows: [] });
        }
        if (url.endsWith("/tobys-cloud-documents")) {
          return jsonResponse({ rows_upserted: 1 });
        }
        return new Response("unexpected", { status: 500 });
      }),
    );

    await worker.scheduled(
      {} as ScheduledController,
      env({
        POSTS: memoryKv({
          Hello: "# Hello\n\nFrom the namespace.\n",
          Draft: "---\nvisible: false\n---\n# Draft\n\nsecret draft\n",
          "not a slug": "# Nope\n\nignored\n",
        }),
      }),
    );
    const write = calls.find((call) => call.url.endsWith("/tobys-cloud-documents"));
    expect(write?.body).toMatchObject({
      upsert_rows: [{ id: "Hello", excerpt: "From the namespace." }],
    });
    expect(JSON.stringify(write?.body)).not.toContain("secret draft");
  });

  it("does not write when the namespace has no public posts", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ rows: [] }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(worker.scheduled({} as ScheduledController, env())).rejects.toThrow(
      "no public documents",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("cron", () => {
  it("skips when the api key is missing", async () => {
    await expect(
      worker.scheduled({} as ScheduledController, env({ TURBOPUFFER_API_KEY: undefined })),
    ).resolves.toBeUndefined();
  });
});
