import type { Context, Next } from "hono";
// Bindings are per-app; only AUTH_* fields are read.
// Cookie helpers are local so Wrangler can bundle this package without
// resolving `hono/cookie` from packages/auth-client/node_modules.
import {
  clientAccess,
  originAllowed,
  type AuthClientId,
} from "./clients";
import {
  LOGOUT_TTL_SEC,
  SESSION_TTL_SEC,
  TICKET_TTL_SEC,
  issuePayload,
  signAuthToken,
  verifyAuthToken,
  type AuthPayload,
} from "./jwt";

export const SESSION_COOKIE = "auth_session";

/** One in-progress SSO login per browser. The app sets it; auth echoes it. */
export const LOGIN_STATE_COOKIE = "auth_state";

/** Covers a slow login. The ticket itself lasts two minutes after success. */
export const LOGIN_STATE_TTL_SEC = 900;

const LOGIN_STATE_RE = /^[A-Za-z0-9_-]{43}$/;

export type AuthEnv = {
  AUTH_JWT_SECRET?: string;
  AUTH_ISSUER?: string;
};

function envOf(c: Context): AuthEnv {
  return c.env as AuthEnv;
}

function readCookie(c: Context, name: string): string | null {
  const header = c.req.header("Cookie");
  if (!header) {
    return null;
  }
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function writeCookie(
  c: Context,
  name: string,
  value: string,
  maxAge: number,
): void {
  const secure = new URL(c.req.url).protocol === "https:";
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (secure) {
    parts.push("Secure");
  }
  c.header("Set-Cookie", parts.join("; "), { append: true });
}

export function getIssuer(c: Context): string {
  return (envOf(c).AUTH_ISSUER ?? "https://auth.tobys.cloud").replace(/\/$/, "");
}

export function getJwtSecret(c: Context): string | null {
  const s = envOf(c).AUTH_JWT_SECRET?.trim();
  return s ? s : null;
}

export async function getIdentity(
  c: Context,
  aud: AuthClientId,
): Promise<AuthPayload | null> {
  const secret = getJwtSecret(c);
  if (!secret) {
    return null;
  }
  const token = readCookie(c, SESSION_COOKIE);
  if (!token) {
    return null;
  }
  return verifyAuthToken(secret, token, { aud, typ: "session" });
}

export async function getIsLoggedIn(
  c: Context,
  aud: AuthClientId,
): Promise<boolean> {
  const id = await getIdentity(c, aud);
  return id !== null;
}

export function hasPermission(id: AuthPayload | null, perm: string): boolean {
  return id !== null && id.perms.includes(perm);
}

/** Relative path: leading slash, not protocol-relative, no backslash. Allows `/`. */
export function safeRelativePath(raw: string | undefined | null): string | null {
  const n = (raw ?? "").trim();
  if (n.startsWith("/") && !n.startsWith("//") && !n.includes("\\")) {
    return n;
  }
  return null;
}

/** 32 bytes, base64url, no padding. Anything else is ignored. */
export function isLoginState(value: string): boolean {
  return LOGIN_STATE_RE.test(value);
}

function newLoginState(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function loginStatesMatch(cookie: string | null, query: string): boolean {
  if (!cookie || !isLoginState(cookie) || !isLoginState(query)) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < cookie.length; i++) {
    diff |= cookie.charCodeAt(i) ^ query.charCodeAt(i);
  }
  return diff === 0;
}

function samePermissions(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const left = [...a].sort();
  const right = [...b].sort();
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) {
      return false;
    }
  }
  return true;
}

export type LiveSessionUser = {
  permissions: string[];
};

export function authorizeUrl(
  c: Context,
  client: AuthClientId,
  nextPath: string,
): string {
  const issuer = getIssuer(c);
  const origin = new URL(c.req.url).origin;
  const redirect = `${origin}/auth/callback`;
  const state = newLoginState();
  writeCookie(c, LOGIN_STATE_COOKIE, state, LOGIN_STATE_TTL_SEC);
  const params = new URLSearchParams({
    client,
    redirect,
    next: safeRelativePath(nextPath) ?? "/",
    state,
  });
  return `${issuer}/authorize?${params.toString()}`;
}

export function logoutUrl(c: Context, token: string, nextPath = "/"): string {
  const issuer = getIssuer(c);
  const origin = new URL(c.req.url).origin;
  const params = new URLSearchParams({
    token,
    redirect: `${origin}${safeRelativePath(nextPath) ?? "/"}`,
  });
  return `${issuer}/logout?${params.toString()}`;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;");
}

/**
 * Clear this app's cookie and answer with a page that navigates to auth.
 * A 302 is blocked by form-action 'self' after the logout POST.
 */
export async function logoutHandoff(
  c: Context,
  client: AuthClientId,
  nextPath = "/",
): Promise<Response> {
  const secret = getJwtSecret(c);
  if (!secret) {
    return c.text("AUTH_JWT_SECRET is not set", 500);
  }
  const id = await getIdentity(c, client);
  if (!id) {
    return c.redirect(safeRelativePath(nextPath) ?? "/");
  }
  const token = await signAuthToken(
    secret,
    issuePayload(id.sub, "auth", [], "logout", LOGOUT_TTL_SEC),
  );
  clearSession(c);
  const href = escapeHtmlAttr(logoutUrl(c, token, nextPath));
  c.header("Cache-Control", "no-store");
  return c.html(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${href}"><title>Logging out</title></head><body><p><a href="${href}">Continue</a></p></body></html>`,
  );
}

export function clearSession(c: Context): void {
  writeCookie(c, SESSION_COOKIE, "", 0);
}

export async function setSessionCookie(
  c: Context,
  payload: AuthPayload,
): Promise<void> {
  const secret = getJwtSecret(c);
  if (!secret) {
    throw new Error("AUTH_JWT_SECRET is not set");
  }
  const session = issuePayload(
    payload.sub,
    payload.aud,
    payload.perms,
    "session",
    SESSION_TTL_SEC,
    payload.amr,
  );
  const jwt = await signAuthToken(secret, session);
  writeCookie(c, SESSION_COOKIE, jwt, SESSION_TTL_SEC);
}

/** Any signed-in session on the auth Worker (no permission check). */
export function requireLocalSession() {
  return async (c: Context, next: Next): Promise<Response | void> => {
    const id = await getIdentity(c, "auth");
    if (id) {
      await next();
      return;
    }
    const nextPath = new URL(c.req.url).pathname + new URL(c.req.url).search;
    return c.redirect(`/login?next=${encodeURIComponent(nextPath)}`);
  };
}

/**
 * Auth Worker routes. Pass loadUser so a deleted or changed account is not
 * trusted from the cookie. Downstream sites have no user directory.
 */
export function requireLocalAuth(
  permission = "auth:admin",
  loadUser?: (c: Context, email: string) => Promise<LiveSessionUser | null>,
) {
  return async (c: Context, next: Next): Promise<Response | void> => {
    const id = await getIdentity(c, "auth");
    const url = new URL(c.req.url);
    const nextPath = url.pathname + url.search;
    if (!id) {
      return c.redirect(`/login?next=${encodeURIComponent(nextPath)}`);
    }
    if (!loadUser) {
      if (hasPermission(id, permission)) {
        await next();
        return;
      }
      return c.redirect("/me");
    }
    const user = await loadUser(c, id.sub);
    if (!user) {
      clearSession(c);
      return c.redirect(`/login?next=${encodeURIComponent(nextPath)}`);
    }
    if (!samePermissions(user.permissions, id.perms)) {
      await setSessionCookie(c, { ...id, perms: user.permissions });
    }
    if (!user.permissions.includes(permission)) {
      return c.redirect("/me");
    }
    await next();
  };
}

export function requireAuth(client: AuthClientId, permission?: string) {
  return async (c: Context, next: Next): Promise<Response | void> => {
    const id = await getIdentity(c, client);
    const allowed =
      id !== null &&
      (permission ? hasPermission(id, permission) : clientAccess(id.perms, client));
    if (allowed) {
      await next();
      return;
    }
    if (id) {
      return c.text("Forbidden", 403);
    }
    const nextPath = new URL(c.req.url).pathname + new URL(c.req.url).search;
    return c.redirect(authorizeUrl(c, client, nextPath));
  };
}

export async function handleCallback(
  c: Context,
  client: AuthClientId,
): Promise<Response> {
  const secret = getJwtSecret(c);
  if (!secret) {
    return c.text("AUTH_JWT_SECRET is not set", 500);
  }
  const ticket = c.req.query("ticket") ?? "";
  const next = safeRelativePath(c.req.query("next")) ?? "/";
  const payload = await verifyAuthToken(secret, ticket, {
    aud: client,
    typ: "ticket",
  });
  if (!payload) {
    return c.redirect(authorizeUrl(c, client, next));
  }
  const requestOrigin = new URL(c.req.url).origin;
  if (!originAllowed(client, requestOrigin, requestOrigin)) {
    return c.text("Invalid origin", 400);
  }
  if (
    !loginStatesMatch(
      readCookie(c, LOGIN_STATE_COOKIE),
      c.req.query("state") ?? "",
    )
  ) {
    return c.text("Invalid login state", 400);
  }
  await setSessionCookie(c, payload);
  writeCookie(c, LOGIN_STATE_COOKIE, "", 0);
  return c.redirect(next);
}

export async function signTicket(
  secret: string,
  email: string,
  client: AuthClientId,
  perms: string[],
): Promise<string> {
  const payload = issuePayload(
    email,
    client,
    perms,
    "ticket",
    TICKET_TTL_SEC,
  );
  return signAuthToken(secret, payload);
}
