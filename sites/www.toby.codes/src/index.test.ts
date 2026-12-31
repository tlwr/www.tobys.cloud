import { describe, expect, it } from "vitest";
import { app } from "./index";
import type { Env } from "./env";

const assets404 = {
  fetch: async () => new Response("not found", { status: 404 }),
} as unknown as Fetcher;

const emptyPosts = {
  get: async () => null,
  put: async () => {},
  delete: async () => {},
  list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
} as unknown as KVNamespace;

const emptyTags = {
  get: async () => null,
  put: async () => {},
  delete: async () => {},
  list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
} as unknown as KVNamespace;

function env(): Env {
  return {
    ASSETS: assets404,
    POSTS: emptyPosts,
    TAGS: emptyTags,
    AUTH_JWT_SECRET: "test-jwt-secret-at-least-32-chars!!",
    AUTH_ISSUER: "https://auth.tobys.cloud",
  };
}

describe("public pages", () => {
  it("links to posts and does not serve /work", async () => {
    const home = await app.request("/", {}, env());
    expect(home.status).toBe(200);
    const homeHtml = await home.text();
    expect(homeHtml).toContain('href="/posts"');
    const search = homeHtml.match(/<form class="site-search"[\s\S]*?<\/form>/)?.[0] ?? "";
    expect(search).toContain('method="get"');
    expect(search).toContain('action="https://search.tobys.cloud/"');
    expect(search).toContain('name="q"');
    expect(search).toContain('placeholder="Search posts"');
    expect(search).not.toContain("<button");
    expect(home.headers.get("content-security-policy")).toContain(
      "form-action 'self' https://search.tobys.cloud",
    );
    expect(homeHtml).toContain("viewport-fit=cover");
    expect(homeHtml).toContain('apple-mobile-web-app-title" content="Toby"');
    expect(homeHtml).not.toContain('href="/work"');
    expect(homeHtml).not.toContain("work-grafana-power-usage");

    const posts = await app.request("/posts", {}, env());
    expect(posts.status).toBe(200);
    expect(await posts.text()).not.toContain('href="/work"');

    const work = await app.request("/work", {}, env());
    expect(work.status).toBe(404);
    const workHtml = await work.text();
    expect(workHtml).toContain("404 NOT FOUND");
    expect(workHtml).not.toContain("Power measurement");
    expect(workHtml).not.toContain('href="/work"');
  });
});

describe("post routes", () => {
  it("serves HTML post with link to .md above content", async () => {
    const res = await app.request(
      "/posts/2020-02-FOSDEM-2020",
      {},
      env(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('href="/posts/2020-02-FOSDEM-2020.md"');
    expect(html).toContain("Read as markdown");
    expect(html).toContain("Eurostar");
    // Layout nav present on HTML version
    expect(html).toContain("Toby Lorne");
    expect(html).toContain('href="/posts"');
    expect(html).toContain('hx-get="/session-nav"');
    expect(html).toContain("htmx.min.js");
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain("Log out");
    expect(res.headers.get("cache-control")).toContain("public");
    expect(res.headers.get("cache-tag")).toContain("post-2020-02-FOSDEM-2020");
  });

  it("serves raw markdown without layout or frontmatter for .md suffix", async () => {
    const posts = {
      get: async (key: string) => {
        if (key === "With-Meta") {
          return "---\nvisible: true\n---\n# Title\n\nBody only.\n";
        }
        return null;
      },
      put: async () => {},
      delete: async () => {},
      list: async () => ({
        keys: [{ name: "With-Meta" }],
        list_complete: true,
        cacheStatus: null,
      }),
    } as unknown as KVNamespace;

    const res = await app.request(
      "/posts/With-Meta.md",
      {},
      { ...env(), POSTS: posts },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    const body = await res.text();
    expect(body).toContain("# Title");
    expect(body).toContain("Body only.");
    expect(body).not.toContain("visible:");
    expect(body).not.toContain("---");
    expect(body).not.toContain("<nav>");
    expect(body).not.toContain("site-search");
    expect(body).not.toContain("Toby Lorne");
  });

  it("404s hidden posts on the public URL even when signed in", async () => {
    const posts = {
      get: async () => "---\nvisible: false\n---\n# Draft\n",
      put: async () => {},
      delete: async () => {},
      list: async () => ({
        keys: [{ name: "Draft" }],
        list_complete: true,
        cacheStatus: null,
      }),
    } as unknown as KVNamespace;

    const { issuePayload, signAuthToken } = await import("@tobys/auth-client");
    const jwt = await signAuthToken(
      "test-jwt-secret-at-least-32-chars!!",
      issuePayload(
        "toby@toby.codes",
        "toby-codes",
        ["toby-codes:admin"],
        "session",
        3600,
      ),
    );

    const html = await app.request(
      "/posts/Draft",
      { headers: { Cookie: `auth_session=${jwt}` } },
      { ...env(), POSTS: posts },
    );
    expect(html.status).toBe(404);
    expect(html.headers.get("cache-control")).toContain("public");
  });

  it("404s hidden posts for anonymous users", async () => {
    const posts = {
      get: async () => "---\nvisible: false\n---\n# Draft\n",
      put: async () => {},
      delete: async () => {},
      list: async () => ({
        keys: [{ name: "Draft" }],
        list_complete: true,
        cacheStatus: null,
      }),
    } as unknown as KVNamespace;

    const html = await app.request(
      "/posts/Draft",
      {},
      { ...env(), POSTS: posts },
    );
    expect(html.status).toBe(404);

    const md = await app.request(
      "/posts/Draft.md",
      {},
      { ...env(), POSTS: posts },
    );
    expect(md.status).toBe(404);
  });

  it("returns plain 404 for missing .md", async () => {
    const res = await app.request("/posts/no-such-post.md", {}, env());
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("404");
  });

  it("404s an invalid slug and tags the posts list", async () => {
    for (const path of ["/posts/a,b", "/posts/%C4%80", "/posts/%C4%80.md"]) {
      const res = await app.request(path, {}, env());
      expect(res.status, path).toBe(404);
      expect(res.headers.get("cache-tag"), path).toBe("pages,posts");
    }
  });

  it("serves an image from assets without forwarding validators", async () => {
    let seen = "";
    let conditional = false;
    const res = await app.request(
      "/images/sidecar-manager.png",
      { headers: { "If-None-Match": '"poison"' } },
      {
        ...env(),
        ASSETS: {
          fetch: async (input: RequestInfo) => {
            const forwarded = new Request(input);
            seen = new URL(forwarded.url).pathname;
            conditional = forwarded.headers.has("If-None-Match");
            return new Response("png", {
              status: 200,
              headers: { "content-type": "image/png", etag: '"png"' },
            });
          },
        } as unknown as Fetcher,
      },
    );
    expect(conditional).toBe(false);
    expect(seen).toBe("/images/sidecar-manager.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBeNull();
    expect(res.headers.get("cache-control")).toContain("max-age=3600");
  });

  it("404s scanner paths without fetching them from assets", async () => {
    const fetched: string[] = [];
    const assets = {
      fetch: async (input: RequestInfo) => {
        fetched.push(new URL(new Request(input).url).pathname);
        return new Response("secret", { status: 200 });
      },
    } as unknown as Fetcher;
    for (const path of ["/.env", "/wp-admin/install.php", "/%2f%2eenv", "/.git/config"]) {
      const res = await app.request(path, {}, { ...env(), ASSETS: assets });
      expect(res.status, path).toBe(404);
      expect(await res.text()).toContain("404");
    }
    expect(fetched).toEqual([]);
  });

  it("serves the home-screen icon and manifest", async () => {
    const icon = await app.request("/apple-touch-icon.png", {}, env());
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/png");
    expect(icon.headers.get("cache-control")).toBe("public, max-age=86400");
    const manifest = await app.request("/manifest.webmanifest", {}, env());
    expect(manifest.status).toBe(200);
    expect(await manifest.json()).toMatchObject({
      short_name: "Toby",
      display: "standalone",
    });
  });

  it("returns the CSRF 403 for an unsafe request with no origin", async () => {
    const res = await app.request("/inngest", { method: "DELETE" }, env());
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Forbidden");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
});
