import { describe, expect, it } from "vitest";
import { app } from "./index";
import type { Env } from "./env";
import {
  LOGIN_STATE_COOKIE,
  LOGIN_STATE_TTL_SEC,
  issuePayload,
  signAuthToken,
  verifyAuthToken,
} from "@tobys/auth-client";

const JWT = "test-jwt-secret-at-least-32-chars!!";

const assets404 = {
  fetch: async () => new Response("not found", { status: 404 }),
} as unknown as Fetcher;

const emptyKv = {
  get: async () => null,
  put: async () => {},
  delete: async () => {},
  list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
} as unknown as KVNamespace;

function env(): Env {
  return {
    ASSETS: assets404,
    POSTS: emptyKv,
    TAGS: emptyKv,
    AUTH_JWT_SECRET: JWT,
    AUTH_ISSUER: "https://auth.tobys.cloud",
  };
}

async function sessionCookie(): Promise<string> {
  const jwt = await signAuthToken(
    JWT,
    issuePayload(
      "toby@toby.codes",
      "toby-codes",
      ["toby-codes:admin"],
      "session",
      3600,
    ),
  );
  return `auth_session=${jwt}`;
}

function setCookies(res: Response): string[] {
  return typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie") ?? ""].filter(Boolean);
}

function cookieValue(header: string, name: string): string {
  return decodeURIComponent(header.split(";")[0].slice(name.length + 1));
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("Origin")) {
    headers.set("Origin", "http://localhost");
  }
  return app.request(path, { ...init, headers }, env());
}

describe("auth", () => {
  it("GET /login redirects to the central issuer", async () => {
    const login = await request("/login");
    expect(login.status).toBe(302);
    const loc = login.headers.get("location") ?? "";
    expect(loc).toContain("https://auth.tobys.cloud/authorize");
    expect(loc).toContain("client=toby-codes");

    const home = await request("/");
    const homeHtml = await home.text();
    expect(homeHtml).not.toContain('href="/login"');
    expect(homeHtml).toContain('hx-get="/session-nav"');
    expect(homeHtml).not.toContain('href="/admin"');
    expect(home.headers.get("cache-control")).toContain("public");
    expect(home.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(home.headers.get("x-frame-options")).toBe("DENY");
    expect(home.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(home.headers.get("cache-tag")).toContain("home");
  });

  it("GET /session-nav is empty unless signed in", async () => {
    const anon = await request("/session-nav");
    expect(anon.status).toBe(200);
    expect(await anon.text()).toBe("");
    expect(anon.headers.get("cache-control")).toContain("private");
    expect(anon.headers.get("cache-control")).toContain("no-store");

    const cookie = await sessionCookie();
    const authed = await request("/session-nav", {
      headers: { Cookie: cookie },
    });
    expect(authed.status).toBe(200);
    const html = await authed.text();
    expect(html).toContain('href="/admin"');
    expect(html).toContain("Log out");
    expect(html).not.toContain("<html");
  });

  it("protects /admin then allows a valid session JWT", async () => {
    const unauth = await request("/admin");
    expect(unauth.status).toBe(302);
    expect(unauth.headers.get("location")).toContain("/authorize");

    const cookie = await sessionCookie();
    const admin = await request("/admin", { headers: { Cookie: cookie } });
    expect(admin.status).toBe(200);
    const html = await admin.text();
    expect(html).toContain('href="/admin/posts"');
    expect(html).toContain("Log out");
    expect(admin.headers.get("cache-control")).toContain("no-store");
  });

  it("logout posts a page that continues to the issuer", async () => {
    const cookie = await sessionCookie();
    const get = await request("/logout", { headers: { Cookie: cookie } });
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
    expect(setCookies(get)).toEqual([]);

    const res = await request("/logout", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("https://auth.tobys.cloud/logout");
    expect(html).toContain('http-equiv="refresh"');
    const token = html.match(/token=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/)?.[1] ?? "";
    const payload = await verifyAuthToken(JWT, token, { aud: "auth", typ: "logout" });
    expect(payload?.sub).toBe("toby@toby.codes");
    expect(setCookies(res).find((c) => c.startsWith("auth_session="))).toContain(
      "Max-Age=0",
    );
  });

  it("sets one login-state cookie and puts it on the authorize URL", async () => {
    const login = await request("/login");
    const stateCookie = setCookies(login).find((c) =>
      c.startsWith(`${LOGIN_STATE_COOKIE}=`),
    );
    expect(stateCookie).toBeTruthy();
    expect(stateCookie).toContain("HttpOnly");
    expect(stateCookie).toContain("SameSite=Lax");
    expect(stateCookie).toContain(`Max-Age=${LOGIN_STATE_TTL_SEC}`);
    expect(stateCookie).not.toContain("Secure");
    const state = cookieValue(stateCookie ?? "", LOGIN_STATE_COOKIE);
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const loc = new URL(login.headers.get("location") ?? "");
    expect(loc.searchParams.get("state")).toBe(state);

    const secure = await app.request("https://www.toby.codes/login", {}, env());
    const secureCookie = setCookies(secure).find((c) =>
      c.startsWith(`${LOGIN_STATE_COOKIE}=`),
    );
    expect(secureCookie).toContain("Secure");
  });

  async function ticket(): Promise<string> {
    return signAuthToken(
      JWT,
      issuePayload(
        "toby@toby.codes",
        "toby-codes",
        ["toby-codes:admin"],
        "ticket",
        120,
      ),
    );
  }

  it("exchanges a ticket for a session cookie", async () => {
    const state = "a".repeat(43);
    const res = await request(
      `/auth/callback?ticket=${encodeURIComponent(await ticket())}&next=/admin&state=${state}`,
      { headers: { Cookie: `${LOGIN_STATE_COOKIE}=${state}` } },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin");
    const raw = setCookies(res);
    expect(raw.some((c) => c.startsWith("auth_session="))).toBe(true);
    expect(raw.find((c) => c.startsWith(`${LOGIN_STATE_COOKIE}=`))).toContain(
      "Max-Age=0",
    );
  });

  it("sends a protocol-relative next back to /", async () => {
    const state = "b".repeat(43);
    const signed = await ticket();
    for (const next of ["//evil.com", "/\\evil.com"]) {
      const res = await request(
        `/auth/callback?ticket=${encodeURIComponent(signed)}&next=${encodeURIComponent(next)}&state=${state}`,
        { headers: { Cookie: `${LOGIN_STATE_COOKIE}=${state}` } },
      );
      expect(res.status, next).toBe(302);
      expect(res.headers.get("location"), next).toBe("/");
      expect(setCookies(res).some((c) => c.startsWith("auth_session="))).toBe(
        true,
      );
    }
  });

  it("rejects a callback whose state does not match the cookie", async () => {
    const res = await request(
      `/auth/callback?ticket=${encodeURIComponent(await ticket())}&next=/admin&state=${"b".repeat(43)}`,
      { headers: { Cookie: `${LOGIN_STATE_COOKIE}=${"a".repeat(43)}` } },
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Invalid login state");
    expect(setCookies(res)).toEqual([]);
  });

  it("rejects a callback with no login-state cookie", async () => {
    const res = await request(
      `/auth/callback?ticket=${encodeURIComponent(await ticket())}&next=${encodeURIComponent("//evil.com")}&state=${"a".repeat(43)}`,
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(setCookies(res)).toEqual([]);
  });

  it("does not forward a protocol-relative next when the ticket is bad", async () => {
    const res = await request(
      `/auth/callback?ticket=nope&next=${encodeURIComponent("//evil.com")}`,
    );
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location") ?? "");
    expect(loc.searchParams.get("next")).toBe("/");
    expect(loc.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("redirects a ticket whose signature is not base64", async () => {
    const res = await request(
      `/auth/callback?ticket=${encodeURIComponent("aaa.bbb.!!!!")}&next=/admin`,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/authorize");
    expect(setCookies(res).some((c) => c.startsWith("auth_session="))).toBe(
      false,
    );
  });
});
