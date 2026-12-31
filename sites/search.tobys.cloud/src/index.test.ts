import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "./env";
import worker from "./index";

function env(overrides: Partial<Env> = {}): Env {
  return {
    TURBOPUFFER_API_KEY: "test-key",
    TURBOPUFFER_REGION: "gcp-europe-west1",
    TURBOPUFFER_NAMESPACE: "tobys-cloud-documents",
    ...overrides,
  };
}

const hits = {
  rows: [
    {
      $dist: 1.4,
      id: "2020-02-FOSDEM-2020",
      title: "FOSDEM 2020",
      url: "https://www.toby.codes/posts/2020-02-FOSDEM-2020",
      excerpt: "A weekend in Brussels.",
      site: "www.toby.codes",
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("search page", () => {
  it("shows the form and the shared stylesheet", async () => {
    const res = await worker.fetch(new Request("https://search.tobys.cloud/"), env());
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("https://assets.tobys.cloud/v1/toby.css");
    expect(html).toContain('name="q"');
    expect(html).toContain("www.toby.codes/posts");
    expect(html).toContain("viewport-fit=cover");
    expect(html).toContain('apple-mobile-web-app-title" content="search"');
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("serves the home-screen manifest and icon", async () => {
    const manifest = await worker.fetch(
      new Request("https://search.tobys.cloud/manifest.webmanifest"),
      env(),
    );
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(await manifest.json()).toMatchObject({
      short_name: "search",
      display: "standalone",
    });
    const icon = await worker.fetch(
      new Request("https://search.tobys.cloud/apple-touch-icon.png"),
      env(),
    );
    expect(icon.headers.get("content-type")).toBe("image/png");
  });

  it("escapes the query and renders a hit", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe(
        "https://gcp-europe-west1.turbopuffer.com/v2/namespaces/tobys-cloud-documents/query",
      );
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      const body = JSON.parse(String(init?.body)) as { rank_by: unknown };
      expect(body.rank_by).toEqual([
        "Sum",
        [
          ["Product", 3, ["title", "BM25", '"><script>']],
          ["text", "BM25", '"><script>'],
        ],
      ]);
      return jsonResponse(hits);
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await worker.fetch(
      new Request('https://search.tobys.cloud/?q=%22%3E%3Cscript%3E'),
      env(),
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("FOSDEM 2020");
    expect(html).toContain("https://www.toby.codes/posts/2020-02-FOSDEM-2020");
    expect(html).toContain("A weekend in Brussels.");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&quot;&gt;&lt;script&gt;");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not link a result outside the public site", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          rows: [
            {
              id: "x",
              title: "Elsewhere",
              url: "javascript:alert(1)",
              excerpt: "no",
            },
          ],
        }),
      ),
    );
    const res = await worker.fetch(
      new Request("https://search.tobys.cloud/?q=elsewhere"),
      env(),
    );
    const html = await res.text();
    expect(html).toContain("<li>Elsewhere");
    expect(html).not.toContain("javascript:");
  });

  it("says when nothing is configured", async () => {
    const res = await worker.fetch(
      new Request("https://search.tobys.cloud/?q=nomad"),
      env({ TURBOPUFFER_API_KEY: "" }),
    );
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("Search is not configured.");
  });

  it("returns json from /search", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(hits)));
    const res = await worker.fetch(
      new Request("https://search.tobys.cloud/search?q=fosdem"),
      env(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      query: "fosdem",
      hits: [
        {
          title: "FOSDEM 2020",
          url: "https://www.toby.codes/posts/2020-02-FOSDEM-2020",
          excerpt: "A weekend in Brussels.",
        },
      ],
    });
  });

  it("404s scanner paths", async () => {
    const res = await worker.fetch(
      new Request("https://search.tobys.cloud/wp-admin/install.php"),
      env(),
    );
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
  });
});

describe("reindex", () => {
  it("is not on the public worker", async () => {
    const res = await worker.fetch(
      new Request("https://search.tobys.cloud/reindex", {
        method: "POST",
        headers: { authorization: "Bearer test-token" },
      }),
      env(),
    );
    expect(res.status).toBe(404);
  });
});
