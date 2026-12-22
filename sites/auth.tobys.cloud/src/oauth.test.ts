import { describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { app } from "./index";
import type { Env } from "./env";
import { MAX_PUBLIC_CLIENTS, verifyOidcJwt } from "./oauth";
import { REGISTER_MAX_ATTEMPTS } from "./ratelimit";
import { listUsers } from "./users";

class MemoryKV {
  private store = new Map<string, string>();
  async get(key: string) {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string) {
    this.store.set(key, value);
  }
  async delete(key: string) {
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

class MemoryD1 {
  events: { type: string; email: string; detail: string | null }[] = [];
  async batch() {
    return [];
  }
  prepare(sql: string) {
    const events = this.events;
    return {
      async run() {
        return { success: true };
      },
      bind(...args: unknown[]) {
        return {
          async run() {
            if (sql.includes("INSERT")) {
              events.push({
                type: String(args[2]),
                email: String(args[3]),
                detail: args[7] == null ? null : String(args[7]),
              });
            }
            return { success: true };
          },
          async all() {
            return { results: [] };
          },
        };
      },
    };
  }
}

const SECRET = "test-jwt-secret-at-least-32-chars";

function env(users: MemoryKV, audit = new MemoryD1()) {
  return {
    USERS: users as unknown as KVNamespace,
    AUDIT: audit as unknown as D1Database,
    AUTH_JWT_SECRET: SECRET,
  } as Env & { AUTH_JWT_SECRET: string };
}

async function adminCookie(users: MemoryKV): Promise<string> {
  await users.put(
    "toby@toby.codes",
    JSON.stringify({
      email: "toby@toby.codes",
      hashedPassword: await bcrypt.hash("s3cret", 4),
      permissions: ["auth:admin"],
    }),
  );
  const res = await app.request(
    "/login",
    {
      method: "POST",
      body: new URLSearchParams({
        email: "toby@toby.codes",
        password: "s3cret",
      }),
      headers: { Origin: "http://localhost" },
    },
    env(users),
  );
  const raw =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie") ?? ""];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  let s = "";
  for (const b of new Uint8Array(digest)) {
    s += String.fromCharCode(b);
  }
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

const VERIFIER = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";

async function redirectTarget(res: Response): Promise<URL> {
  const html = await res.text();
  const href = html.match(/href="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "";
  return new URL(href);
}

describe("oidc", () => {
  it("publishes discovery and a signing key", async () => {
    const users = new MemoryKV();
    const discovery = await app.request(
      "/.well-known/openid-configuration",
      {},
      env(users),
    );
    expect(discovery.status).toBe(200);
    const doc = (await discovery.json()) as {
      issuer: string;
      jwks_uri: string;
      grant_types_supported: string[];
    };
    expect(doc.issuer).toBe("https://auth.tobys.cloud");
    expect(doc.jwks_uri).toBe("https://auth.tobys.cloud/oauth/jwks");
    expect(doc.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
    const jwks = await app.request("/oauth/jwks", {}, env(users));
    const body = (await jwks.json()) as { keys: { kty: string; alg: string }[] };
    expect(body.keys[0]?.kty).toBe("RSA");
    expect(body.keys[0]?.alg).toBe("RS256");
  });

  it("rejects Basic credentials that are not base64", async () => {
    const users = new MemoryKV();
    const res = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: "nope",
        }),
        headers: {
          Authorization: "Basic !!!!",
          "content-type": "application/x-www-form-urlencoded",
        },
      },
      env(users),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "invalid_client" });
  });

  it("rejects a userinfo token whose signature is not base64", async () => {
    const users = new MemoryKV();
    const res = await app.request(
      "/oauth/userinfo",
      { headers: { Authorization: "Bearer aaa.bbb.!!!!" } },
      env(users),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "invalid_token" });
  });

  it("issues an authorization code and id token", async () => {
    const users = new MemoryKV();
    const audit = new MemoryD1();
    const cookie = await adminCookie(users);
    const e = env(users, audit);
    const created = await app.request(
      "/oauth/apps",
      {
        method: "POST",
        body: new URLSearchParams({
          name: "Outline",
          redirect_uris: "https://notes.example/callback",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      e,
    );
    expect(created.status).toBe(200);
    const html = await created.text();
    const clientId = html.match(/Client ID<\/strong> <code>(oc_[^<]+)/)?.[1] ?? "";
    const secret = html.match(/Client secret<\/strong> <code>([^<]+)/)?.[1] ?? "";
    expect(clientId).toMatch(/^oc_/);
    expect(secret.length).toBeGreaterThan(20);

    const codeChallenge = await s256(VERIFIER);
    const authorize = await app.request(
      `/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent("https://notes.example/callback")}&scope=openid&state=xyz&nonce=n1&code_challenge=${codeChallenge}&code_challenge_method=S256`,
      { headers: { Cookie: cookie } },
      e,
    );
    expect(authorize.status).toBe(200);
    expect(await authorize.text()).toContain("Authorize Outline");

    const consent = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: "https://notes.example/callback",
          scope: "openid",
          state: "xyz",
          nonce: "n1",
          code_challenge: codeChallenge,
          code_challenge_method: "S256",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      e,
    );
    expect(consent.status).toBe(200);
    const back = await redirectTarget(consent);
    expect(back.origin).toBe("https://notes.example");
    expect(back.searchParams.get("state")).toBe("xyz");
    const code = back.searchParams.get("code") ?? "";

    const token = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://notes.example/callback",
          client_id: clientId,
          client_secret: secret,
          code_verifier: VERIFIER,
        }),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      },
      e,
    );
    expect(token.status).toBe(200);
    expect(token.headers.get("cache-control")).toBe("no-store");
    const tokens = (await token.json()) as {
      access_token: string;
      id_token: string;
      token_type: string;
    };
    expect(tokens.token_type).toBe("Bearer");
    const jwks = (await (await app.request("/oauth/jwks", {}, e)).json()) as {
      keys: JsonWebKey[];
    };
    const claims = await verifyOidcJwt(tokens.id_token, jwks.keys[0]);
    expect(claims?.sub).toBe("toby@toby.codes");
    expect(claims?.aud).toBe(clientId);
    expect(claims?.nonce).toBe("n1");
    expect(claims?.iss).toBe("https://auth.tobys.cloud");
    expect(claims?.email_verified).toBe(false);
    expect(claims?.perms).toBeUndefined();

    const userinfo = await app.request(
      "/oauth/userinfo",
      { headers: { Authorization: `Bearer ${tokens.access_token}` } },
      e,
    );
    expect(userinfo.status).toBe(200);
    expect(((await userinfo.json()) as { email: string }).email).toBe(
      "toby@toby.codes",
    );

    const replay = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://notes.example/callback",
          client_id: clientId,
          client_secret: secret,
          code_verifier: VERIFIER,
        }),
      },
      e,
    );
    expect(replay.status).toBe(400);
    expect(audit.events.some((event) => event.type === "oauth.token")).toBe(true);
  });

  it("rejects a redirect URI that was not registered", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const created = await app.request(
      "/oauth/apps",
      {
        method: "POST",
        body: new URLSearchParams({
          name: "Nope",
          redirect_uris: "https://ok.example/callback",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users),
    );
    const clientId =
      (await created.text()).match(/Client ID<\/strong> <code>(oc_[^<]+)/)?.[1] ?? "";
    const res = await app.request(
      `/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent("https://evil.example/callback")}&scope=openid`,
      { headers: { Cookie: cookie } },
      env(users),
    );
    expect(res.status).toBe(400);
  });

  it("rejects a response type other than code", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const created = await app.request(
      "/oauth/apps",
      {
        method: "POST",
        body: new URLSearchParams({
          name: "Notes",
          redirect_uris: "https://notes.example/callback",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users),
    );
    const clientId =
      (await created.text()).match(/Client ID<\/strong> <code>(oc_[^<]+)/)?.[1] ?? "";
    const res = await app.request(
      `/oauth/authorize?response_type=token&client_id=${clientId}&redirect_uri=${encodeURIComponent("https://notes.example/callback")}&scope=openid&code_challenge=${await s256(VERIFIER)}&code_challenge_method=S256`,
      { headers: { Cookie: cookie } },
      env(users),
    );
    expect(res.status).toBe(200);
    expect((await redirectTarget(res)).searchParams.get("error")).toBe("invalid_request");
  });

  it("accepts ChatGPT's public client for the jasmijnvink MCP resource", async () => {
    const users = new MemoryKV();
    await users.put(
      "jasmijn@example.com",
      JSON.stringify({
        email: "jasmijn@example.com",
        hashedPassword: await bcrypt.hash("s3cret", 4),
        permissions: ["jvnl:admin"],
      }),
    );
    const login = await app.request(
      "/login",
      {
        method: "POST",
        body: new URLSearchParams({
          email: "jasmijn@example.com",
          password: "s3cret",
        }),
        headers: { Origin: "http://localhost" },
      },
      env(users),
    );
    const cookie = (
      typeof login.headers.getSetCookie === "function"
        ? login.headers.getSetCookie()
        : [login.headers.get("set-cookie") ?? ""]
    )
      .map((part) => part.split(";")[0])
      .join("; ");
    const clientId = "https://chatgpt.com/oauth/client.json";
    const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      if (String(input) === clientId) {
        return new Response(
          JSON.stringify({
            client_id: clientId,
            client_name: "ChatGPT",
            redirect_uris: [redirect],
            token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
          }),
          { status: 200 },
        );
      }
      return realFetch(input);
    };
    try {
      const challenge = await s256(VERIFIER);
      const consent = await app.request(
        "/oauth/authorize",
        {
          method: "POST",
          body: new URLSearchParams({
            response_type: "code",
            client_id: clientId,
            redirect_uri: redirect,
            scope: "openid email jvnl",
            state: "st",
            code_challenge: challenge,
            code_challenge_method: "S256",
            resource: "https://jasmijnvink.com/mcp",
          }),
          headers: { Origin: "http://localhost", Cookie: cookie },
        },
        env(users),
      );
      expect(consent.status).toBe(200);
      const back = await redirectTarget(consent);
      expect(back.searchParams.get("iss")).toBe("https://auth.tobys.cloud");
      const code = back.searchParams.get("code") ?? "";
      const token = await app.request(
        "/oauth/token",
        {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: redirect,
            client_id: clientId,
            code_verifier: VERIFIER,
            resource: "https://jasmijnvink.com/mcp",
          }),
        },
        env(users),
      );
      expect(token.status).toBe(200);
      const body = (await token.json()) as { access_token: string; scope: string };
      expect(body.scope).toContain("jvnl");
      const jwks = (await (await app.request("/oauth/jwks", {}, env(users))).json()) as {
        keys: JsonWebKey[];
      };
      const access = await verifyOidcJwt(body.access_token, jwks.keys[0]);
      expect(access?.aud).toBe("https://jasmijnvink.com/mcp");
      expect(access?.perms).toBeUndefined();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("lets a PKCE-only app exchange a code without a client secret", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const created = await app.request(
      "/oauth/apps",
      {
        method: "POST",
        body: new URLSearchParams({
          name: "Grok",
          client_id: "oc_jasmijnvink",
          redirect_uris: "https://grok.com/connectors-oauth-exchange-code/",
          public: "1",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users),
    );
    const html = await created.text();
    expect(html).toContain("PKCE only");
    expect(html).not.toContain("<strong>Client secret</strong>");
    const clientId = html.match(/Client ID<\/strong> <code>(oc_[^<]+)/)?.[1] ?? "";
    expect(clientId).toBe("oc_jasmijnvink");
    const account = JSON.parse((await users.get("toby@toby.codes")) ?? "{}") as {
      permissions: string[];
    };
    account.permissions = ["auth:admin", "jvnl:admin"];
    await users.put("toby@toby.codes", JSON.stringify(account));
    const challenge = await s256(VERIFIER);
    const consent = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          scope: "openid email jvnl",
          code_challenge: challenge,
          code_challenge_method: "S256",
          resource: "https://jasmijnvink.com/mcp",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users),
    );
    expect(consent.status).toBe(200);
    const code = (await redirectTarget(consent)).searchParams.get("code") ?? "";
    const token = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: clientId,
          code_verifier: VERIFIER,
          resource: "https://jasmijnvink.com/mcp",
        }),
      },
      env(users),
    );
    expect(token.status).toBe(200);
  });

  it("mints an erg MCP token only for a user with erg:read", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const created = await app.request(
      "/oauth/apps",
      {
        method: "POST",
        body: new URLSearchParams({
          name: "Grok erg",
          client_id: "oc_erg",
          redirect_uris: "https://grok.com/connectors-oauth-exchange-code/",
          public: "1",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users),
    );
    expect(created.status).toBe(200);
    const challenge = await s256(VERIFIER);
    const denied = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: "oc_erg",
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          scope: "openid email erg",
          code_challenge: challenge,
          code_challenge_method: "S256",
          resource: "https://erg.tobys.cloud/mcp",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users),
    );
    expect((await redirectTarget(denied)).searchParams.get("error")).toBe(
      "access_denied",
    );
    const account = JSON.parse((await users.get("toby@toby.codes")) ?? "{}") as {
      permissions: string[];
    };
    account.permissions = ["auth:admin", "erg:read"];
    await users.put("toby@toby.codes", JSON.stringify(account));
    const consent = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: "oc_erg",
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          scope: "openid email erg",
          code_challenge: challenge,
          code_challenge_method: "S256",
          resource: "https://erg.tobys.cloud/mcp",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users),
    );
    const code = (await redirectTarget(consent)).searchParams.get("code") ?? "";
    const token = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: "oc_erg",
          code_verifier: VERIFIER,
          resource: "https://erg.tobys.cloud/mcp",
        }),
      },
      env(users),
    );
    expect(token.status).toBe(200);
    const body = (await token.json()) as { access_token: string; scope: string };
    expect(body.scope).toBe("openid email erg");
    const jwks = (await (await app.request("/oauth/jwks", {}, env(users))).json()) as {
      keys: JsonWebKey[];
    };
    const access = await verifyOidcJwt(body.access_token, jwks.keys[0]);
    expect(access?.aud).toBe("https://erg.tobys.cloud/mcp");
    expect(access?.scope).toBe("openid email erg");
  });

  it("accepts an MCP authorize request that names only the resource scope", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const created = await app.request(
      "/oauth/apps",
      {
        method: "POST",
        body: new URLSearchParams({
          name: "Executor erg",
          client_id: "oc_erg",
          redirect_uris: "https://grok.com/connectors-oauth-exchange-code/",
          public: "1",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users),
    );
    expect(created.status).toBe(200);
    const account = JSON.parse((await users.get("toby@toby.codes")) ?? "{}") as {
      permissions: string[];
    };
    account.permissions = ["auth:admin", "erg:read"];
    await users.put("toby@toby.codes", JSON.stringify(account));
    const signedIn = await app.request(
      "/login",
      {
        method: "POST",
        body: new URLSearchParams({ email: "toby@toby.codes", password: "s3cret" }),
        headers: { Origin: "http://localhost" },
      },
      env(users),
    );
    const raw =
      typeof signedIn.headers.getSetCookie === "function"
        ? signedIn.headers.getSetCookie()
        : [signedIn.headers.get("set-cookie") ?? ""];
    const session = raw.map((part) => part.split(";")[0]).join("; ");
    const challenge = await s256(VERIFIER);
    const authorizeUrl = (scope: string, resource?: string) => {
      const params = new URLSearchParams({
        response_type: "code",
        client_id: "oc_erg",
        redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
        scope,
        state: "xyz",
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      if (resource) {
        params.set("resource", resource);
      }
      return `/oauth/authorize?${params}`;
    };
    const headers = { Cookie: session };

    const allowed = await app.request(
      authorizeUrl("erg", "https://erg.tobys.cloud/mcp"),
      { headers },
      env(users),
    );
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toContain("Authorize Executor erg");

    const noResource = await app.request(authorizeUrl("erg"), { headers }, env(users));
    expect((await redirectTarget(noResource)).searchParams.get("error")).toBe("invalid_scope");

    const otherScope = await app.request(
      authorizeUrl("profile", "https://erg.tobys.cloud/mcp"),
      { headers },
      env(users),
    );
    expect((await redirectTarget(otherScope)).searchParams.get("error")).toBe("invalid_scope");

    const wrongResource = await app.request(
      authorizeUrl("erg", "https://jasmijnvink.com/mcp"),
      { headers },
      env(users),
    );
    expect((await redirectTarget(wrongResource)).searchParams.get("error")).toBe(
      "invalid_scope",
    );

    const jvnlScope = await app.request(
      authorizeUrl("jvnl", "https://jasmijnvink.com/mcp"),
      { headers },
      env(users),
    );
    expect((await redirectTarget(jvnlScope)).searchParams.get("error")).toBe("access_denied");

    const consent = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: "oc_erg",
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          scope: "erg",
          state: "xyz",
          code_challenge: challenge,
          code_challenge_method: "S256",
          resource: "https://erg.tobys.cloud/mcp",
        }),
        headers: { Origin: "http://localhost", Cookie: session },
      },
      env(users),
    );
    const code = (await redirectTarget(consent)).searchParams.get("code") ?? "";
    const token = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: "oc_erg",
          code_verifier: VERIFIER,
          resource: "https://erg.tobys.cloud/mcp",
        }),
      },
      env(users),
    );
    expect(token.status).toBe(200);
    const body = (await token.json()) as { scope: string };
    expect(body.scope).toBe("openid email erg");
  });

  it("registers a PKCE-only client for an allowed assistant redirect", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const e = env(users);
    const registered = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          client_name: "Grok",
          redirect_uris: ["https://grok.com/connectors-oauth-exchange-code/"],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code"],
        }),
        headers: { "content-type": "application/json" },
      },
      e,
    );
    expect(registered.status).toBe(201);
    const reg = (await registered.json()) as { client_id: string };
    expect(reg.client_id).toMatch(/^oc_/);

    const rejected = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          redirect_uris: ["https://evil.example/callback"],
        }),
        headers: { "content-type": "application/json" },
      },
      e,
    );
    expect(rejected.status).toBe(400);

    const challenge = await s256(VERIFIER);
    const consent = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: reg.client_id,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          scope: "openid",
          code_challenge: challenge,
          code_challenge_method: "S256",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      e,
    );
    expect(consent.status).toBe(200);
    const code = (await redirectTarget(consent)).searchParams.get("code") ?? "";
    const token = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: reg.client_id,
          code_verifier: VERIFIER,
        }),
      },
      e,
    );
    expect(token.status).toBe(200);
    const issued = (await token.json()) as { refresh_token?: string; expires_in?: number };
    expect(issued.expires_in).toBe(3600);
    expect(issued.refresh_token).toBeTruthy();
  });

  it("returns the oldest public client when the same redirect is registered again", async () => {
    const users = new MemoryKV();
    const redirect = ["https://grok.com/connectors-oauth-exchange-code/"];
    const stored = {
      name: "Grok",
      redirectUris: redirect,
      secretHash: "",
      publicClient: true,
    };
    await users.put(
      "oauth:client:oc_secretold",
      JSON.stringify({
        id: "oc_secretold",
        name: "Confidential",
        redirectUris: redirect,
        secretHash: "hashed-secret",
        createdAt: "2020-01-01T00:00:00.000Z",
      }),
    );
    await users.put(
      "oauth:client:oc_newer",
      JSON.stringify({
        ...stored,
        id: "oc_newer",
        createdAt: "2026-10-07T00:00:00.000Z",
      }),
    );
    await users.put(
      "oauth:client:oc_older",
      JSON.stringify({
        ...stored,
        id: "oc_older",
        createdAt: "2026-10-01T00:00:00.000Z",
      }),
    );
    const again = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          client_name: "Grok again",
          redirect_uris: redirect,
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
      },
      env(users),
    );
    expect(again.status).toBe(200);
    const body = (await again.json()) as {
      client_id: string;
      client_name: string;
      grant_types: string[];
    };
    expect(body.client_id).toBe("oc_older");
    expect(body.client_name).toBe("Grok");
    expect(body.grant_types).toEqual(["authorization_code", "refresh_token"]);

    const claude = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          redirect_uris: [
            "https://claude.com/api/mcp/auth_callback",
            "https://claude.ai/api/mcp/auth_callback",
          ],
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
      },
      env(users),
    );
    expect(claude.status).toBe(201);
    const created = (await claude.json()) as { client_id: string };
    const reordered = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          redirect_uris: [
            "https://claude.ai/api/mcp/auth_callback",
            "https://claude.com/api/mcp/auth_callback",
          ],
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
      },
      env(users),
    );
    expect(reordered.status).toBe(200);
    expect(((await reordered.json()) as { client_id: string }).client_id).toBe(created.client_id);
  });

  it("refreshes an MCP token and revokes it when the old refresh token is reused", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const saved = JSON.parse((await users.get("toby@toby.codes")) ?? "{}") as {
      permissions: string[];
    };
    saved.permissions = ["auth:admin", "erg:read"];
    await users.put("toby@toby.codes", JSON.stringify(saved));
    const e = env(users);
    const registered = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          client_name: "Grok",
          redirect_uris: ["https://grok.com/connectors-oauth-exchange-code/"],
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
      },
      e,
    );
    const clientId = ((await registered.json()) as { client_id: string }).client_id;
    const other = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
      },
      e,
    );
    const otherId = ((await other.json()) as { client_id: string }).client_id;
    const consent = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          scope: "openid email",
          code_challenge: await s256(VERIFIER),
          code_challenge_method: "S256",
          resource: "https://erg.tobys.cloud/mcp",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      e,
    );
    const code = (await redirectTarget(consent)).searchParams.get("code") ?? "";
    const token = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: clientId,
          code_verifier: VERIFIER,
          resource: "https://erg.tobys.cloud/mcp",
        }),
      },
      e,
    );
    const first = (await token.json()) as { refresh_token: string; access_token: string };
    const refresh = (refreshToken: string, extra?: Record<string, string>) =>
      app.request(
        "/oauth/token",
        {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            client_id: clientId,
            ...extra,
          }),
        },
        e,
      );

    const wrongResource = await refresh(first.refresh_token, {
      resource: "https://jasmijnvink.com/mcp",
    });
    expect(wrongResource.status).toBe(400);
    expect(((await wrongResource.json()) as { error: string }).error).toBe("invalid_target");

    const withSecret = await refresh(first.refresh_token, { client_secret: "nope" });
    expect(withSecret.status).toBe(401);

    const wrongClient = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: first.refresh_token,
          client_id: otherId,
        }),
      },
      e,
    );
    expect(wrongClient.status).toBe(400);

    const rotated = await refresh(first.refresh_token);
    expect(rotated.status).toBe(200);
    const second = (await rotated.json()) as {
      refresh_token: string;
      access_token: string;
      scope: string;
    };
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(second.scope).toBe("openid email erg");
    const jwks = (await (await app.request("/oauth/jwks", {}, e)).json()) as {
      keys: JsonWebKey[];
    };
    const access = await verifyOidcJwt(second.access_token, jwks.keys[0]);
    expect(access?.aud).toBe("https://erg.tobys.cloud/mcp");
    expect(access?.scope).toBe("openid email erg");

    const replay = await refresh(first.refresh_token);
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { refresh_token: string }).refresh_token).toBe(
      second.refresh_token,
    );

    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(first.refresh_token),
    );
    const hash = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    await users.delete(`oauth:refresh-grace:${hash}`);
    const reused = await refresh(first.refresh_token);
    expect(reused.status).toBe(400);
    expect(((await reused.json()) as { error: string }).error).toBe("invalid_grant");
    const successor = await refresh(second.refresh_token);
    expect(successor.status).toBe(400);
  });

  it("revokes the current refresh token after more than eight rotations", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const saved = JSON.parse((await users.get("toby@toby.codes")) ?? "{}") as {
      permissions: string[];
    };
    saved.permissions = ["auth:admin", "erg:read"];
    await users.put("toby@toby.codes", JSON.stringify(saved));
    const e = env(users);
    const registered = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          client_name: "Grok",
          redirect_uris: ["https://grok.com/connectors-oauth-exchange-code/"],
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
      },
      e,
    );
    const clientId = ((await registered.json()) as { client_id: string }).client_id;
    const consent = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          scope: "openid",
          code_challenge: await s256(VERIFIER),
          code_challenge_method: "S256",
          resource: "https://erg.tobys.cloud/mcp",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      e,
    );
    const code = (await redirectTarget(consent)).searchParams.get("code") ?? "";
    const issued = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: clientId,
          code_verifier: VERIFIER,
        }),
      },
      e,
    );
    let current = ((await issued.json()) as { refresh_token: string }).refresh_token;
    const original = current;
    for (let i = 0; i < 9; i++) {
      const rotated = await app.request(
        "/oauth/token",
        {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: current,
            client_id: clientId,
          }),
        },
        e,
      );
      expect(rotated.status, String(i)).toBe(200);
      current = ((await rotated.json()) as { refresh_token: string }).refresh_token;
    }
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(original),
    );
    const hash = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    await users.delete(`oauth:refresh-grace:${hash}`);
    const reused = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: original,
          client_id: clientId,
        }),
      },
      e,
    );
    expect(reused.status).toBe(400);
    const latest = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: current,
          client_id: clientId,
        }),
      },
      e,
    );
    expect(latest.status).toBe(400);
    expect(((await latest.json()) as { error: string }).error).toBe("invalid_grant");
  });

  it("still refreshes a token that was issued before refresh families", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const saved = JSON.parse((await users.get("toby@toby.codes")) ?? "{}") as {
      permissions: string[];
    };
    saved.permissions = ["auth:admin", "erg:read"];
    await users.put("toby@toby.codes", JSON.stringify(saved));
    const e = env(users);
    const registered = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          client_name: "Grok",
          redirect_uris: ["https://grok.com/connectors-oauth-exchange-code/"],
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
      },
      e,
    );
    const clientId = ((await registered.json()) as { client_id: string }).client_id;
    const consent = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          scope: "openid",
          code_challenge: await s256(VERIFIER),
          code_challenge_method: "S256",
          resource: "https://erg.tobys.cloud/mcp",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      e,
    );
    const code = (await redirectTarget(consent)).searchParams.get("code") ?? "";
    const issued = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: clientId,
          code_verifier: VERIFIER,
        }),
      },
      e,
    );
    const refreshToken = ((await issued.json()) as { refresh_token: string }).refresh_token;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(refreshToken),
    );
    const hash = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const stored = JSON.parse((await users.get(`oauth:refresh:${hash}`)) ?? "{}") as {
      familyId?: string;
    };
    const familyId = stored.familyId ?? "";
    delete stored.familyId;
    await users.put(`oauth:refresh:${hash}`, JSON.stringify(stored));
    await users.delete(`oauth:family:${familyId}`);
    const rotated = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: clientId,
        }),
      },
      e,
    );
    expect(rotated.status).toBe(200);
    const next = ((await rotated.json()) as { refresh_token: string }).refresh_token;
    const nextDigest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(next),
    );
    const nextHash = [...new Uint8Array(nextDigest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const nextRecord = JSON.parse(
      (await users.get(`oauth:refresh:${nextHash}`)) ?? "{}",
    ) as { familyId?: string };
    expect(nextRecord.familyId).toBeTruthy();
    expect(await users.get(`oauth:family:${nextRecord.familyId}`)).toBe("1");
  });

  it("refuses a code exchange after erg:read is removed", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const saved = JSON.parse((await users.get("toby@toby.codes")) ?? "{}") as {
      permissions: string[];
    };
    saved.permissions = ["auth:admin", "erg:read"];
    await users.put("toby@toby.codes", JSON.stringify(saved));
    const e = env(users);
    const registered = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          client_name: "Grok",
          redirect_uris: ["https://grok.com/connectors-oauth-exchange-code/"],
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
      },
      e,
    );
    const clientId = ((await registered.json()) as { client_id: string }).client_id;
    const consent = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          scope: "openid",
          code_challenge: await s256(VERIFIER),
          code_challenge_method: "S256",
          resource: "https://erg.tobys.cloud/mcp",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      e,
    );
    const code = (await redirectTarget(consent)).searchParams.get("code") ?? "";
    saved.permissions = ["auth:admin"];
    await users.put("toby@toby.codes", JSON.stringify(saved));
    const token = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: clientId,
          code_verifier: VERIFIER,
        }),
      },
      e,
    );
    expect(token.status).toBe(400);
    expect(token.headers.get("cache-control")).toBe("no-store");
    expect(await token.json()).toEqual({ error: "invalid_grant" });
  });

  it("refuses a refresh after erg:read is removed", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const saved = JSON.parse((await users.get("toby@toby.codes")) ?? "{}") as {
      permissions: string[];
    };
    saved.permissions = ["auth:admin", "erg:read"];
    await users.put("toby@toby.codes", JSON.stringify(saved));
    const e = env(users);
    const registered = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          client_name: "Grok",
          redirect_uris: ["https://grok.com/connectors-oauth-exchange-code/"],
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
      },
      e,
    );
    const clientId = ((await registered.json()) as { client_id: string }).client_id;
    const consent = await app.request(
      "/oauth/authorize",
      {
        method: "POST",
        body: new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          scope: "openid",
          code_challenge: await s256(VERIFIER),
          code_challenge_method: "S256",
          resource: "https://erg.tobys.cloud/mcp",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      e,
    );
    const code = (await redirectTarget(consent)).searchParams.get("code") ?? "";
    const token = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: clientId,
          code_verifier: VERIFIER,
        }),
      },
      e,
    );
    const refreshToken = ((await token.json()) as { refresh_token: string }).refresh_token;
    saved.permissions = ["auth:admin"];
    await users.put("toby@toby.codes", JSON.stringify(saved));
    const denied = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: clientId,
        }),
      },
      e,
    );
    expect(denied.status).toBe(400);
    expect(((await denied.json()) as { error: string }).error).toBe("invalid_grant");
    saved.permissions = ["auth:admin", "erg:read"];
    await users.put("toby@toby.codes", JSON.stringify(saved));
    const again = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: clientId,
        }),
      },
      e,
    );
    expect(again.status).toBe(400);
  });

  it("puts expenses:write on the MCP token only when the user can add rows", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const created = await app.request(
      "/oauth/apps",
      {
        method: "POST",
        body: new URLSearchParams({
          name: "Grok expenses",
          client_id: "oc_expenses",
          redirect_uris: "https://grok.com/connectors-oauth-exchange-code/",
          public: "1",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users),
    );
    expect(created.status).toBe(200);
    const account = JSON.parse((await users.get("toby@toby.codes")) ?? "{}") as {
      permissions: string[];
    };
    const challenge = await s256(VERIFIER);
    async function mint(permissions: string[]) {
      account.permissions = permissions;
      await users.put("toby@toby.codes", JSON.stringify(account));
      const consent = await app.request(
        "/oauth/authorize",
        {
          method: "POST",
          body: new URLSearchParams({
            response_type: "code",
            client_id: "oc_expenses",
            redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
            scope: "expenses",
            code_challenge: challenge,
            code_challenge_method: "S256",
            resource: "https://expenses.tobys.cloud/mcp",
          }),
          headers: { Origin: "http://localhost", Cookie: cookie },
        },
        env(users),
      );
      return consent;
    }

    const denied = await mint(["auth:admin"]);
    expect((await redirectTarget(denied)).searchParams.get("error")).toBe("access_denied");

    const reader = await mint(["auth:admin", "expenses:read"]);
    const readCode = (await redirectTarget(reader)).searchParams.get("code") ?? "";
    const readToken = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: readCode,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: "oc_expenses",
          code_verifier: VERIFIER,
          resource: "https://expenses.tobys.cloud/mcp",
        }),
      },
      env(users),
    );
    expect(readToken.status).toBe(200);
    expect(((await readToken.json()) as { scope: string }).scope).toBe("openid email expenses");

    const writer = await mint(["auth:admin", "expenses:write"]);
    const writeCode = (await redirectTarget(writer)).searchParams.get("code") ?? "";
    const writeToken = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: writeCode,
          redirect_uri: "https://grok.com/connectors-oauth-exchange-code/",
          client_id: "oc_expenses",
          code_verifier: VERIFIER,
          resource: "https://expenses.tobys.cloud/mcp",
        }),
      },
      env(users),
    );
    expect(writeToken.status).toBe(200);
    const writeBody = (await writeToken.json()) as { scope: string; refresh_token: string };
    expect(writeBody.scope).toBe("openid email expenses expenses:write");

    account.permissions = ["auth:admin", "expenses:read"];
    await users.put("toby@toby.codes", JSON.stringify(account));
    const refreshed = await app.request(
      "/oauth/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: writeBody.refresh_token,
          client_id: "oc_expenses",
        }),
      },
      env(users),
    );
    expect(refreshed.status).toBe(200);
    expect(((await refreshed.json()) as { scope: string }).scope).toBe("openid email expenses");
  });

  it("shows the expenses consent page when the grant is newer than the session", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const created = await app.request(
      "/oauth/apps",
      {
        method: "POST",
        body: new URLSearchParams({
          name: "Executor expenses",
          client_id: "oc_expenses_exec",
          redirect_uris: "https://executor.finch-barb.ts.net/api/oauth/callback",
          public: "1",
        }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users),
    );
    expect(created.status).toBe(200);
    const challenge = await s256(VERIFIER);
    const query = new URLSearchParams({
      response_type: "code",
      client_id: "oc_expenses_exec",
      redirect_uri: "https://executor.finch-barb.ts.net/api/oauth/callback",
      scope: "expenses",
      state: "xyz",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: "https://expenses.tobys.cloud/mcp",
    });
    const stale = await app.request(
      `/oauth/authorize?${query}`,
      { headers: { Cookie: cookie } },
      env(users),
    );
    expect((await redirectTarget(stale)).searchParams.get("error")).toBe("access_denied");

    const account = JSON.parse((await users.get("toby@toby.codes")) ?? "{}") as {
      permissions: string[];
    };
    account.permissions = ["auth:admin", "expenses:read"];
    await users.put("toby@toby.codes", JSON.stringify(account));
    const granted = await app.request(
      `/oauth/authorize?${query}`,
      { headers: { Cookie: cookie } },
      env(users),
    );
    expect(granted.status).toBe(200);
    const html = await granted.text();
    expect(html).toContain("Authorize Executor expenses");
    expect(html).toContain(">Allow</button>");
    expect(html).not.toContain("access_denied");
  });

  it("refuses OIDC on a host that is not the issuer", async () => {
    const users = new MemoryKV();
    const res = await app.request(
      "https://auth-tobys-cloud.example.workers.dev/.well-known/openid-configuration",
      {},
      env(users),
    );
    expect(res.status).toBe(400);
  });

  it("rejects an unknown path on a public connector host", async () => {
    const users = new MemoryKV();
    const res = await app.request(
      "/oauth/register",
      {
        method: "POST",
        body: JSON.stringify({
          client_name: "Grok",
          redirect_uris: ["https://grok.com/connectors-oauth-exchange-code/extra"],
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
      },
      env(users),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_redirect_uri" });
  });

  it("caps public registration per IP and in total", async () => {
    const users = new MemoryKV();
    const host = "executor.finch-barb.ts.net";
    await users.put("oauth:http-hosts", JSON.stringify({ hosts: [host] }));
    const register = (i: number, ip: string) =>
      app.request(
        "/oauth/register",
        {
          method: "POST",
          body: JSON.stringify({
            client_name: "Executor",
            redirect_uris: [`https://${host}/api/oauth/callback/${i}`],
            token_endpoint_auth_method: "none",
          }),
          headers: {
            "content-type": "application/json",
            "CF-Connecting-IP": ip,
          },
        },
        env(users),
      );

    for (let i = 0; i < REGISTER_MAX_ATTEMPTS; i++) {
      const res = await register(i, "203.0.113.8");
      expect(res.status, String(i)).toBe(201);
    }
    const limited = await register(REGISTER_MAX_ATTEMPTS, "203.0.113.8");
    expect(limited.status).toBe(429);
    const otherIp = await register(REGISTER_MAX_ATTEMPTS, "203.0.113.9");
    expect(otherIp.status).toBe(201);

    const created = REGISTER_MAX_ATTEMPTS + 1;
    for (let i = created; i < MAX_PUBLIC_CLIENTS; i++) {
      const res = await register(i, `203.0.113.${(i % 20) + 10}`);
      expect(res.status, String(i)).toBe(201);
    }
    const full = await register(MAX_PUBLIC_CLIENTS, "203.0.113.50");
    expect(full.status).toBe(429);
    const reuse = await register(0, "203.0.113.51");
    expect(reuse.status).toBe(200);
    expect(((await reuse.json()) as { client_id: string }).client_id).toMatch(/^oc_/);
  });
});

const EXECUTOR_HOST = "executor.finch-barb.ts.net";
const EXECUTOR_CALLBACK = `http://${EXECUTOR_HOST}/api/auth/callback/sso`;

describe("http tailnet hosts", () => {
  async function postHost(
    users: MemoryKV,
    cookie: string,
    host: string,
    audit = new MemoryD1(),
    path = "/oauth/http-hosts",
  ) {
    return app.request(
      path,
      {
        method: "POST",
        body: new URLSearchParams({ host }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users, audit),
    );
  }

  async function createApp(
    users: MemoryKV,
    cookie: string,
    redirect: string,
    audit = new MemoryD1(),
    name = "Executor",
  ) {
    return app.request(
      "/oauth/apps",
      {
        method: "POST",
        body: new URLSearchParams({ name, redirect_uris: redirect }),
        headers: { Origin: "http://localhost", Cookie: cookie },
      },
      env(users, audit),
    );
  }

  it("lets an admin allow an exact tailnet hostname for http redirects", async () => {
    const users = new MemoryKV();
    const audit = new MemoryD1();
    const cookie = await adminCookie(users);
    const e = env(users, audit);

    const before = await createApp(users, cookie, EXECUTOR_CALLBACK, audit);
    expect(before.status).toBe(400);
    expect(await before.text()).toContain("listed tailnet host");

    const added = await postHost(users, cookie, "Executor.Finch-Barb.ts.net.", audit);
    expect(added.status).toBe(302);
    expect(added.headers.get("location")).toContain("/oauth/apps");
    expect(await users.get("oauth:http-hosts")).toBe(
      JSON.stringify({ hosts: [EXECUTOR_HOST] }),
    );
    expect(audit.events.filter((event) => event.type === "oauth.http_host.add")).toEqual([
      expect.objectContaining({
        email: "toby@toby.codes",
        detail: EXECUTOR_HOST,
      }),
    ]);

    const again = await postHost(users, cookie, EXECUTOR_HOST, audit);
    expect(again.status).toBe(302);
    expect(audit.events.filter((event) => event.type === "oauth.http_host.add")).toHaveLength(1);

    const page = await app.request("/oauth/apps", { headers: { Cookie: cookie } }, e);
    const html = await page.text();
    expect(html).toContain(EXECUTOR_HOST);
    expect(html).toContain("<h4>Add host</h4>");

    const created = await createApp(users, cookie, EXECUTOR_CALLBACK, audit);
    expect(created.status).toBe(200);
    const createdHtml = await created.text();
    const clientId = createdHtml.match(/Client ID<\/strong> <code>(oc_[^<]+)/)?.[1] ?? "";
    expect(clientId).toMatch(/^oc_/);

    const removed = await postHost(
      users,
      cookie,
      EXECUTOR_HOST,
      audit,
      "/oauth/http-hosts/delete",
    );
    expect(removed.status).toBe(302);
    expect(audit.events.some((event) => event.type === "oauth.http_host.remove" && event.detail === EXECUTOR_HOST)).toBe(true);
    expect(JSON.parse((await users.get("oauth:http-hosts")) ?? "{}")).toEqual({ hosts: [] });

    const codeChallenge = await s256(VERIFIER);
    const authorize = await app.request(
      `/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(EXECUTOR_CALLBACK)}&scope=openid&state=xyz&nonce=n1&code_challenge=${codeChallenge}&code_challenge_method=S256`,
      { headers: { Cookie: cookie } },
      e,
    );
    expect(authorize.status).toBe(200);
    expect(await authorize.text()).toContain("Authorize Executor");

    const blocked = await createApp(users, cookie, EXECUTOR_CALLBACK, audit, "Executor again");
    expect(blocked.status).toBe(400);

    const listed = await listUsers(users as unknown as KVNamespace);
    expect(listed.map((user) => user.email)).toEqual(["toby@toby.codes"]);
  });

  it("rejects hostnames outside the tailnet suffix and still allows localhost and https", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    for (const host of [
      "example.com",
      "finch-barb.ts.net",
      "notfinch-barb.ts.net",
      "http://executor.finch-barb.ts.net",
      "executor.finch-barb.ts.net:80",
      "executor.finch-barb.ts.net/callback",
    ]) {
      const res = await postHost(users, cookie, host);
      expect(res.status, host).toBe(400);
      expect(await res.text()).toContain("finch-barb.ts.net");
    }

    const nested = await postHost(users, cookie, "a.b.finch-barb.ts.net");
    expect(nested.status).toBe(302);

    const local = await createApp(users, cookie, "http://127.0.0.1:8787/callback", new MemoryD1(), "Local");
    expect(local.status).toBe(200);
    const https = await createApp(
      users,
      cookie,
      "https://executor.finch-barb.ts.net/api/auth/callback/sso",
      new MemoryD1(),
      "Https",
    );
    expect(https.status).toBe(200);
    const evil = await createApp(users, cookie, "http://evil.example/callback");
    expect(evil.status).toBe(400);
  });

  it("ignores hosts in the document that do not match the suffix", async () => {
    const users = new MemoryKV();
    const audit = new MemoryD1();
    const cookie = await adminCookie(users);
    await users.put(
      "oauth:http-hosts",
      JSON.stringify({
        hosts: ["evil.example", EXECUTOR_HOST, 5, "not-a-host"],
      }),
    );
    const page = await app.request(
      "/oauth/apps",
      { headers: { Cookie: cookie } },
      env(users, audit),
    );
    const html = await page.text();
    expect(html).toContain(EXECUTOR_HOST);
    expect(html).not.toContain("evil.example");

    const allowed = await createApp(users, cookie, EXECUTOR_CALLBACK, audit);
    expect(allowed.status).toBe(200);
    const denied = await createApp(users, cookie, "http://evil.example/callback", audit, "Evil");
    expect(denied.status).toBe(400);

    const added = await postHost(users, cookie, "other.finch-barb.ts.net", audit);
    expect(added.status).toBe(302);
    expect(JSON.parse((await users.get("oauth:http-hosts")) ?? "{}")).toEqual({
      hosts: [EXECUTOR_HOST, "other.finch-barb.ts.net"],
    });
  });

  it("registers a public client for http on a listed tailnet host", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    const callback = `http://${EXECUTOR_HOST}/api/oauth/callback`;
    const register = (uris: string[]) =>
      app.request(
        "/oauth/register",
        {
          method: "POST",
          body: JSON.stringify({
            client_name: "Executor",
            redirect_uris: uris,
            token_endpoint_auth_method: "none",
          }),
          headers: { "content-type": "application/json" },
        },
        env(users),
      );

    const before = await register([callback]);
    expect(before.status).toBe(400);
    expect(((await before.json()) as { error: string }).error).toBe("invalid_redirect_uri");

    await postHost(users, cookie, EXECUTOR_HOST);
    const registered = await register([callback]);
    expect(registered.status).toBe(201);
    const created = (await registered.json()) as {
      client_id: string;
      token_endpoint_auth_method: string;
      redirect_uris: string[];
    };
    expect(created.client_id).toMatch(/^oc_/);
    expect(created.token_endpoint_auth_method).toBe("none");
    expect(created.redirect_uris).toEqual([callback]);

    const again = await register([callback]);
    expect(again.status).toBe(200);
    expect(((await again.json()) as { client_id: string }).client_id).toBe(created.client_id);

    const httpsCallback = `https://${EXECUTOR_HOST}/api/oauth/callback`;
    const httpsRegistered = await register([httpsCallback]);
    expect(httpsRegistered.status).toBe(201);
    expect(((await httpsRegistered.json()) as { redirect_uris: string[] }).redirect_uris).toEqual([
      httpsCallback,
    ]);

    for (const uri of [
      "http://evil.example/callback",
      "http://localhost/callback",
      "http://127.0.0.1/callback",
      "https://evil.example/callback",
      `http://user:pass@${EXECUTOR_HOST}/api/oauth/callback`,
      `http://${EXECUTOR_HOST}/api/oauth/callback#frag`,
      `https://user:pass@${EXECUTOR_HOST}/api/oauth/callback`,
      `https://${EXECUTOR_HOST}/api/oauth/callback#frag`,
      "http://other.finch-barb.ts.net/api/oauth/callback",
    ]) {
      const rejected = await register([uri]);
      expect(rejected.status, uri).toBe(400);
      expect(((await rejected.json()) as { error: string }).error).toBe("invalid_redirect_uri");
    }

    const grok = await register(["https://grok.com/connectors-oauth-exchange-code/"]);
    expect(grok.status).toBe(201);
  });

  it("stops at 32 hostnames", async () => {
    const users = new MemoryKV();
    const cookie = await adminCookie(users);
    for (let i = 0; i < 32; i++) {
      const res = await postHost(users, cookie, `h${i}.finch-barb.ts.net`);
      expect(res.status).toBe(302);
    }
    const extra = await postHost(users, cookie, "h32.finch-barb.ts.net");
    expect(extra.status).toBe(400);
    expect(await extra.text()).toContain("At most 32");
  });

  it("refuses the host list to someone who is not an admin", async () => {
    const users = new MemoryKV();
    await users.put(
      "guest@toby.codes",
      JSON.stringify({
        email: "guest@toby.codes",
        hashedPassword: await bcrypt.hash("s3cret", 4),
        permissions: [],
      }),
    );
    const login = await app.request(
      "/login",
      {
        method: "POST",
        body: new URLSearchParams({ email: "guest@toby.codes", password: "s3cret" }),
        headers: { Origin: "http://localhost" },
      },
      env(users),
    );
    const cookie =
      typeof login.headers.getSetCookie === "function"
        ? login.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ")
        : (login.headers.get("set-cookie") ?? "").split(";")[0];
    const res = await postHost(users, cookie, EXECUTOR_HOST);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/me");
    expect(await users.get("oauth:http-hosts")).toBeNull();
  });
});
