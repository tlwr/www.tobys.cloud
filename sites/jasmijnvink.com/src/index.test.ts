import { describe, expect, it, beforeEach } from "vitest";
import worker, { app } from "./index";
import type { Env } from "./env";
import type { Picture } from "./pictures";
import { issuePayload, signAuthToken } from "@tobys/auth-client";

class MemoryKV {
  private store = new Map<string, string>();

  constructor(entries: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(entries)) {
      this.store.set(k, v);
    }
  }

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async list() {
    return {
      keys: [...this.store.keys()].map((name) => ({ name })),
      list_complete: true as const,
      cacheStatus: null,
    };
  }
}

class MemoryR2 {
  private store = new Map<string, { body: Uint8Array; contentType?: string }>();

  async put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string,
    opts?: { httpMetadata?: { contentType?: string } },
  ): Promise<void> {
    let body: Uint8Array;
    if (typeof value === "string") {
      body = new TextEncoder().encode(value);
    } else if (ArrayBuffer.isView(value)) {
      body = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    } else {
      body = new Uint8Array(value);
    }
    this.store.set(key, {
      body,
      contentType: opts?.httpMetadata?.contentType,
    });
  }

  async get(key: string) {
    const v = this.store.get(key);
    if (!v) {
      return null;
    }
    return {
      body: v.body,
      httpEtag: '"etag"',
      writeHttpMetadata(headers: Headers) {
        if (v.contentType) {
          headers.set("Content-Type", v.contentType);
        }
      },
    };
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

const assets404 = {
  fetch: async () => new Response("not found", { status: 404 }),
} as unknown as Fetcher;

function pic(partial: Partial<Picture> & { id: string; title: string }): Picture {
  return {
    description: "",
    visible: true,
    tags: [],
    r2Key: `pictures/${partial.id}`,
    contentType: "image/svg+xml",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...partial,
  };
}

const JWT = "test-jwt-secret-at-least-32-chars!!";

function env(
  _users: MemoryKV,
  pictures: MemoryKV,
  tags: MemoryKV,
  images?: MemoryR2,
  fonts?: MemoryR2,
): Env {
  return {
    ASSETS: assets404,
    PICTURES: pictures as unknown as KVNamespace,
    TAGS: tags as unknown as KVNamespace,
    IMAGES: (images ?? new MemoryR2()) as unknown as R2Bucket,
    FONTS: (fonts ?? new MemoryR2()) as unknown as R2Bucket,
    AUTH_JWT_SECRET: JWT,
    AUTH_ISSUER: "https://auth.tobys.cloud",
  };
}

async function loginCookie(
  _users: MemoryKV,
  _pictures: MemoryKV,
  _tags: MemoryKV,
): Promise<string> {
  const jwt = await signAuthToken(
    JWT,
    issuePayload(
      "jasmijn@example.com",
      "jvnl",
      ["jvnl:admin"],
      "session",
      3600,
    ),
  );
  return `auth_session=${jwt}`;
}

function gatewayCtx(site?: {
  fetch(request: Request): Promise<Response>;
}): ExecutionContext {
  return {
    waitUntil() {},
    passThroughOnException() {},
    exports: site ? { Site: site } : {},
    props: {},
  } as unknown as ExecutionContext;
}

describe("jasmijnvink.com", () => {
  let users: MemoryKV;
  let pictures: MemoryKV;
  let tags: MemoryKV;
  let images: MemoryR2;

  beforeEach(async () => {
    users = new MemoryKV();
    pictures = new MemoryKV({
      "1": JSON.stringify(
        pic({ id: "1", title: "Zichtbaar", visible: true, tags: ["portret"] }),
      ),
      "2": JSON.stringify(
        pic({ id: "2", title: "Verborgen", visible: false, tags: ["portret"] }),
      ),
      "3": JSON.stringify(pic({ id: "3", title: "Tweede", visible: true })),
    });
    tags = new MemoryKV({
      portret: JSON.stringify(["1", "2"]),
    });
    images = new MemoryR2();
    const svg = "<svg xmlns='http://www.w3.org/2000/svg'/>";
    await images.put("pictures/1", svg, {
      httpMetadata: { contentType: "image/svg+xml" },
    });
    await images.put("pictures/2", svg, {
      httpMetadata: { contentType: "image/svg+xml" },
    });
    await images.put("pictures/3", svg, {
      httpMetadata: { contentType: "image/svg+xml" },
    });
  });

  it("redirects www to the apex without a public cache entry", async () => {
    for (const method of ["GET", "HEAD"] as const) {
      const res = await app.request(
        "https://www.jasmijnvink.com/pictures/1?x=1",
        { method },
        env(users, pictures, tags, images),
      );
      expect(res.status, method).toBe(301);
      expect(res.headers.get("location"), method).toBe(
        "https://jasmijnvink.com/pictures/1?x=1",
      );
      expect(res.headers.get("cache-control"), method).toBe("private, no-store");
      expect(res.headers.get("cache-tag"), method).toBeNull();
    }
  });

  it("runs the www redirect before the cached entrypoint", async () => {
    let forwarded = false;
    const res = await worker.fetch(
      new Request("https://www.jasmijnvink.com/tags/portret"),
      env(users, pictures, tags, images),
      gatewayCtx({
        fetch: async () => {
          forwarded = true;
          return new Response("cached-apex", {
            status: 200,
            headers: {
              "cache-control":
                "public, max-age=3600, stale-while-revalidate=86400",
            },
          });
        },
      }),
    );
    expect(forwarded).toBe(false);
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(
      "https://jasmijnvink.com/tags/portret",
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("forwards apex requests to the cached entrypoint", async () => {
    const res = await worker.fetch(
      new Request("https://jasmijnvink.com/"),
      env(users, pictures, tags, images),
      gatewayCtx({
        fetch: async () =>
          new Response("from-site", {
            status: 200,
            headers: { "cache-control": "public, max-age=3600" },
          }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("from-site");
  });

  it("still serves the apex when the cached entrypoint is unwired", async () => {
    const res = await worker.fetch(
      new Request("https://jasmijnvink.com/"),
      env(users, pictures, tags, images),
      gatewayCtx(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("public");
    expect(await res.text()).toContain("Jasmijn Vink");
  });

  it("does not publicly cache in-app redirects", async () => {
    const res = await app.request(
      "/beheer/chatgpt",
      {},
      env(users, pictures, tags, images),
    );
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toContain("/beheer/mcp");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("cache-tag")).toBeNull();
  });

  it("serves a webfont from the shared font bucket", async () => {
    const fonts = new MemoryR2();
    await fonts.put("jasmijn/BerkeleyMono-Regular.woff2", "woff2-bytes");
    const res = await app.request(
      "https://jasmijnvink.com/fonts/BerkeleyMono-Regular.woff2",
      {},
      env(users, pictures, tags, images, fonts),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("font/woff2");
    expect(await res.text()).toBe("woff2-bytes");
  });

  it("serves styles.css from assets even when those headers are immutable", async () => {
    const css = "body{color:red}";
    const asset = new Response(css, {
      status: 200,
      headers: {
        "content-type": "text/css; charset=utf-8",
        "cache-control": "public, max-age=0, must-revalidate",
        etag: '"css-etag"',
      },
    });
    Object.defineProperty(asset.headers, "set", {
      value() {
        throw new TypeError("Can't modify immutable headers");
      },
    });
    let sawConditional = false;
    const res = await app.request(
      "/styles.css",
      { headers: { "If-None-Match": '"stale-error"' } },
      {
        ...env(users, pictures, tags, images),
        ASSETS: {
          fetch: async (request: Request) => {
            const forwarded = new Request(request);
            sawConditional =
              forwarded.headers.has("If-None-Match") ||
              forwarded.headers.has("If-Modified-Since");
            return asset;
          },
        } as unknown as Fetcher,
      },
    );
    expect(sawConditional).toBe(false);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/css");
    expect(res.headers.get("cache-control")).toContain("max-age=3600");
    expect(res.headers.get("etag")).toBeNull();
    expect(res.headers.get("content-security-policy")).toBeNull();
    expect(await res.text()).toBe(css);
  });

  it("404s scanner paths without fetching them from assets", async () => {
    const fetched: string[] = [];
    const assets = {
      fetch: async (input: RequestInfo) => {
        fetched.push(new URL(new Request(input).url).pathname);
        return new Response("secret", { status: 200 });
      },
    } as unknown as Fetcher;
    for (const path of [
      "/.env",
      "/wp-login.php",
      "/wp-admin/css/colors/ectoplasm/a8.php",
      "/%2f%2eenv",
    ]) {
      const res = await app.request(
        path,
        {},
        { ...env(users, pictures, tags, images), ASSETS: assets },
      );
      expect(res.status, path).toBe(404);
      expect(await res.text()).toContain("404");
    }
    expect(fetched).toEqual([]);
  });

  it("passes an asset 304 through instead of turning it into a 500", async () => {
    const asset = new Response(null, {
      status: 304,
      headers: {
        "cache-control": "public, max-age=0, must-revalidate",
        etag: '"abc"',
      },
    });
    const res = await app.request(
      "/styles.css",
      {},
      {
        ...env(users, pictures, tags, images),
        ASSETS: { fetch: async () => asset } as unknown as Fetcher,
      },
    );
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
  });

  it("homepage shows latest visible pictures and no login link", async () => {
    const res = await app.request("/", {}, env(users, pictures, tags, images));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Jasmijn Vink");
    expect(html).toContain("alle beelden");
    expect(html).toContain("Zichtbaar");
    expect(html).not.toContain("Verborgen");
    expect(html).not.toContain("inloggen");
    expect(html).not.toContain("href=\"/inloggen\"");
    expect(html).toContain('hx-get="/session-nav"');
    expect(html).toContain("site-nav-primary");
    expect(html).not.toContain("uploaden");
    expect(html).not.toContain("/beheer/mcp");
    expect(html).not.toContain("uitloggen");
    expect(res.headers.get("cache-control")).toContain("public");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(html).not.toContain("hx-vals");
  });

  it("pictures index hides drafts for anonymous users", async () => {
    const res = await app.request(
      "/pictures",
      {},
      env(users, pictures, tags, images),
    );
    const html = await res.text();
    expect(html).toContain("Zichtbaar");
    expect(html).toContain("Tweede");
    expect(html).not.toContain("Verborgen");
  });

  it("404s an invalid tag or picture id and tags the pictures list", async () => {
    const e = env(new MemoryKV(), new MemoryKV(), new MemoryKV());
    for (const path of [
      "/tags/a,b",
      "/tags/%C4%80",
      "/pictures/a,b",
      "/pictures/%C4%80",
      "/pictures/a,b/image",
      "/pictures/%C4%80/image",
    ]) {
      const res = await app.request(path, {}, e);
      expect(res.status, path).toBe(404);
      expect(res.headers.get("cache-tag"), path).toBe("pages,pictures");
    }
  });

  it("404s hidden pictures and images for anonymous users", async () => {
    const show = await app.request(
      "/pictures/2",
      {},
      env(users, pictures, tags, images),
    );
    expect(show.status).toBe(404);
    const img = await app.request(
      "/pictures/2/image",
      {},
      env(users, pictures, tags, images),
    );
    expect(img.status).toBe(404);
  });

  it("serves visible image bytes", async () => {
    const res = await app.request(
      "/pictures/1/image",
      {},
      env(users, pictures, tags, images),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("svg");
    expect(res.headers.get("cache-control")).toContain("public");
    expect(res.headers.get("cache-tag")).toContain("image-1");
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("sandboxes a signed-in picture preview", async () => {
    const cookie = await loginCookie(users, pictures, tags);
    const res = await app.request(
      "/pictures/1/preview",
      { headers: { Cookie: cookie, Origin: "http://localhost" } },
      env(users, pictures, tags, images),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toContain("private");
  });

  it("random redirects to a visible picture", async () => {
    const res = await app.request(
      "/random",
      {},
      env(users, pictures, tags, images),
    );
    expect(res.status).toBe(302);
    const loc = res.headers.get("location") ?? "";
    expect(loc).toMatch(/^\/pictures\/(1|3)$/);
    expect(res.headers.get("cache-control")).toContain("private");
  });

  it("tag show lists only visible pictures for anonymous", async () => {
    const res = await app.request(
      "/tags/portret",
      {},
      env(users, pictures, tags, images),
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Zichtbaar");
    expect(html).not.toContain("Verborgen");
  });

  it("redirects unauthenticated writes to inloggen", async () => {
    const res = await app.request(
      "/pictures/new",
      {},
      env(users, pictures, tags, images),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/authorize");
  });

  it("session fragments show admin chrome; public HTML stays anonymous", async () => {
    const cookie = await loginCookie(users, pictures, tags);
    const e = env(users, pictures, tags, images);

    const home = await app.request(
      "/",
      { headers: { Cookie: cookie, Origin: "http://localhost" } },
      e,
    );
    const homeHtml = await home.text();
    expect(homeHtml).toContain('hx-get="/session-nav"');
    expect(homeHtml).not.toContain("uitloggen");
    expect(homeHtml).not.toContain("Onzichtbaar");
    expect(homeHtml).not.toContain("uploaden");

    const nav = await app.request(
      "/session-nav",
      { headers: { Cookie: cookie, Origin: "http://localhost" } },
      e,
    );
    expect(nav.headers.get("cache-control")).toContain("no-store");
    const navHtml = await nav.text();
    expect(navHtml).toContain("uitloggen");
    expect(navHtml).toContain("uploaden");
    expect(navHtml).toContain("site-nav-admin");
    expect(navHtml).toContain("/beheer/mcp");

    const help = await app.request(
      "/beheer/mcp",
      { headers: { Cookie: cookie, Origin: "http://localhost" } },
      e,
    );
    expect(help.status).toBe(200);
    const helpHtml = await help.text();
    expect(helpHtml).toContain("https://jasmijnvink.com/mcp");
    expect(helpHtml).toContain("AI-assistent");
    expect(helpHtml).toContain("Kies toestaan");
    expect(helpHtml).not.toContain("Als de assistent om OAuth-gegevens vraagt");
    expect(helpHtml).not.toContain("oc_jasmijnvink");
    expect(help.headers.get("cache-control")).toContain("no-store");

    const actions = await app.request(
      "/session-page",
      {
        headers: {
          Cookie: cookie,
          Origin: "http://localhost",
          "HX-Current-URL": "http://localhost/pictures/1",
        },
      },
      e,
    );
    expect(await actions.text()).toContain("Bewerken");

    const hidden = await app.request(
      "/pictures/2",
      { headers: { Cookie: cookie, Origin: "http://localhost" } },
      e,
    );
    expect(hidden.status).toBe(404);
    const editHidden = await app.request(
      "/pictures/2/edit",
      { headers: { Cookie: cookie, Origin: "http://localhost" } },
      e,
    );
    expect(editHidden.status).toBe(200);
    expect(await editHidden.text()).toContain("Verborgen");
  });

  it("logged-in user can upload", async () => {
    const cookie = await loginCookie(users, pictures, tags);
    const e = env(users, pictures, tags, images);

    const svg = new File(
      ["<svg xmlns='http://www.w3.org/2000/svg'/>"],
      "n.svg",
      { type: "image/svg+xml" },
    );
    const form = new FormData();
    form.set("title", "Nieuw");
    form.set("description", "desc");
    form.set("visible", "1");
    form.set("tag_ids", "portret");
    form.set("image", svg);

    const create = await app.request(
      "/pictures",
      {
        method: "POST",
        body: form,
        headers: { Cookie: cookie, Origin: "http://localhost" },
      },
      e,
    );
    expect(create.status).toBe(302);
    expect(create.headers.get("location")).toBe("/pictures/4");
    expect(await pictures.get("4")).toContain("Nieuw");
  });

  it("rejects invalid image type", async () => {
    const cookie = await loginCookie(users, pictures, tags);
    const form = new FormData();
    form.set("title", "Bad");
    form.set("image", new File(["hello"], "x.txt", { type: "text/plain" }));
    const res = await app.request(
      "/pictures",
      {
        method: "POST",
        body: form,
        headers: { Cookie: cookie, Origin: "http://localhost" },
      },
      env(users, pictures, tags, images),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("JPEG, PNG, GIF, WebP, SVG");
  });

  it("updates a picture with multiple tags (duplicate form keys)", async () => {
    const cookie = await loginCookie(users, pictures, tags);
    await tags.put("bergen", JSON.stringify([]));
    const body = new URLSearchParams();
    body.append("title", "Zichtbaar");
    body.append("description", "");
    body.append("visible", "1");
    body.append("tag_ids", "portret");
    body.append("tag_ids", "bergen");
    const res = await app.request(
      "/pictures/1",
      {
        method: "POST",
        body,
        headers: { Cookie: cookie, Origin: "http://localhost" },
      },
      env(users, pictures, tags, images),
    );
    expect(res.status).toBe(302);
    const stored = JSON.parse((await pictures.get("1"))!);
    expect(stored.tags.sort()).toEqual(["bergen", "portret"]);
    expect(JSON.parse((await tags.get("bergen"))!)).toContain("1");
    expect(JSON.parse((await tags.get("portret"))!)).toContain("1");
  });

  it("marks the flash cookie lax and secure only on https", async () => {
    const cookie = await loginCookie(users, pictures, tags);
    const e = env(users, pictures, tags, images);
    const body = new URLSearchParams({
      title: "Zichtbaar",
      description: "",
      visible: "1",
    });

    const local = await app.request(
      "/pictures/1",
      {
        method: "POST",
        body,
        headers: { Cookie: cookie, Origin: "http://localhost" },
      },
      e,
    );
    expect(local.status).toBe(302);
    const localCookie = (local.headers.get("set-cookie") ?? "").toLowerCase();
    expect(localCookie).toContain("samesite=lax");
    expect(localCookie).toContain("httponly");
    expect(localCookie).not.toContain("secure");

    const secure = await app.request(
      "https://jasmijnvink.com/pictures/1",
      {
        method: "POST",
        body,
        headers: { Cookie: cookie, Origin: "https://jasmijnvink.com" },
      },
      e,
    );
    expect(secure.status).toBe(302);
    const secureCookie = secure.headers.get("set-cookie") ?? "";
    const secureLower = secureCookie.toLowerCase();
    expect(secureLower).toContain("samesite=lax");
    expect(secureLower).toContain("secure");
    expect(secureLower).toContain("httponly");

    const flash = secureCookie.split(";")[0];
    const cleared = await app.request(
      "https://jasmijnvink.com/session-nav",
      { headers: { Cookie: `${cookie}; ${flash}` } },
      e,
    );
    expect(cleared.status).toBe(200);
    expect(await cleared.text()).toContain("Afbeelding bijgewerkt");
    const clearCookie = (cleared.headers.get("set-cookie") ?? "").toLowerCase();
    expect(clearCookie).toContain("flash=");
    expect(clearCookie).toContain("samesite=lax");
    expect(clearCookie).toContain("secure");
    expect(clearCookie).toContain("max-age=0");
  });

  it("creates and deletes a tag", async () => {
    const cookie = await loginCookie(users, pictures, tags);
    const e = env(users, pictures, tags, images);

    const create = await app.request(
      "/tags",
      {
        method: "POST",
        body: new URLSearchParams({ id: "zwart-wit" }),
        headers: { Cookie: cookie, Origin: "http://localhost" },
      },
      e,
    );
    expect(create.status).toBe(302);
    expect(await tags.get("zwart-wit")).toBe("[]");

    const del = await app.request(
      "/tags/portret/delete",
      {
        method: "POST",
        headers: { Cookie: cookie, Origin: "http://localhost" },
      },
      e,
    );
    expect(del.status).toBe(302);
    expect(await tags.get("portret")).toBeNull();
    expect(await pictures.get("1")).not.toContain("portret");
    expect(await pictures.get("1")).toContain("Zichtbaar");
  });

  it("returns the CSRF 403 for an unsafe request with no origin", async () => {
    const res = await app.request(
      "/inngest",
      { method: "DELETE" },
      env(new MemoryKV(), new MemoryKV(), new MemoryKV()),
    );
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Forbidden");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
});
