import { Hono, type Context } from "hono";
import { csrf } from "hono/csrf";
import bcrypt from "bcryptjs";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import {
  clearSession,
  clientAccess,
  getIdentity,
  getJwtSecret,
  handleCallback,
  hasPermission,
  isAuthClientId,
  isLoginState,
  originAllowed,
  redirectOriginAllowed,
  requireLocalAuth,
  requireLocalSession,
  safeRelativePath,
  setSessionCookie,
  signTicket,
  verifyAuthToken,
  type AuthClientId,
  type AuthEnv,
} from "@tobys/auth-client";
import { auditMeta, listAudit, writeAudit } from "./audit";
import { securityHeaders } from "./headers";
import {
  oauthAppsDelete,
  oauthAppsGet,
  oauthAppsPost,
  oauthHttpHostsAdd,
  oauthHttpHostsDelete,
  oauthAuthorizeGet,
  oauthAuthorizePost,
  oauthDiscovery,
  oauthJwks,
  oauthRegister,
  oauthToken,
  oauthUserinfo,
} from "./oauth";
import {
  loginLimited,
  noteLoginFailure,
  noteLoginSuccess,
} from "./ratelimit";
import type { Env } from "./env";
import { flash } from "@tobys/ui";
import {
  auditHtml,
  escapeHtml,
  forbiddenHtml,
  layout,
  loginHtml,
  meHtml,
  userEditHtml,
  userNewHtml,
  usersIndexHtml,
} from "./html";
import {
  b64urlToBytes,
  bytesToB64url,
  clearChallengeCookie,
  readChallengeCookie,
  setChallengeCookie,
  userHandle,
  webAuthnRp,
} from "./passkeys";
import {
  countAuthAdmins,
  deleteUser,
  getEmailByPasskeyId,
  getUser,
  isValidEmail,
  listUsers,
  normalizeEmail,
  putUser,
  replaceUserPasskey,
  sanitizePermissions,
  type User,
} from "./users";

export type { Env };

type Bindings = Env & AuthEnv;
type AuthContext = Context<{
  Bindings: Bindings;
  Variables: { cspNonce: string };
}>;

const app = new Hono<{ Bindings: Bindings; Variables: { cspNonce: string } }>();

app.use("*", async (c, next) => {
  // Token requests come from the third-party server, not this site's origin.
  const path = new URL(c.req.url).pathname;
  if (path === "/oauth/token" || path === "/oauth/register") {
    return next();
  }
  return csrf({
    origin: (origin, c) =>
      originAllowed("auth", origin, new URL(c.req.url).origin),
  })(c, next);
});
app.use("*", async (c, next) => {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  c.set("cspNonce", nonce);
  await next();
  for (const [name, value] of Object.entries(securityHeaders(nonce))) {
    c.res.headers.set(name, value);
  }
});

function asString(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v.filter((x): x is string => typeof x === "string");
  }
  if (typeof v === "string" && v) {
    return [v];
  }
  return [];
}

async function page(
  c: AuthContext,
  body: string,
  extra: { title?: string; notice?: string; alert?: string } = {},
) {
  const id = await getIdentity(c, "auth");
  return c.html(
    layout(body, {
      email: id?.sub,
      isAdmin: hasPermission(id, "auth:admin"),
      ...extra,
    }),
  );
}

function loginState(raw: string | undefined | null): string {
  const value = raw ?? "";
  return isLoginState(value) ? value : "";
}

/** Where to send the user on auth.tobys.cloud. `/` and missing → `/me`. */
function authLanding(raw: string | undefined | null): string {
  const n = safeRelativePath(raw);
  if (!n || n === "/") {
    return "/me";
  }
  return n;
}

/** `next` on an app callback. `/` and missing stay `/`, never auth's `/me`. */
function appLanding(raw: string | undefined | null): string {
  const n = safeRelativePath(raw);
  if (!n || n === "/") {
    return "/";
  }
  return n;
}

function parseRedirect(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") {
      return null;
    }
    return u;
  } catch {
    return null;
  }
}

async function ticketDestination(
  c: AuthContext,
  user: User,
  client: AuthClientId,
  redirect: URL,
  next: string,
  state: string,
): Promise<{ url: string } | { error: "forbidden" | "secret" }> {
  if (!clientAccess(user.permissions, client)) {
    return { error: "forbidden" };
  }
  const secret = getJwtSecret(c);
  if (!secret) {
    return { error: "secret" };
  }
  const ticket = await signTicket(secret, user.email, client, user.permissions);
  const dest = new URL("/auth/callback", redirect.origin);
  dest.searchParams.set("ticket", ticket);
  dest.searchParams.set("next", appLanding(next));
  const echoed = loginState(state);
  if (echoed) {
    dest.searchParams.set("state", echoed);
  }
  return { url: dest.toString() };
}

async function finishAuthorize(
  c: AuthContext,
  email: string,
  client: AuthClientId,
  redirect: URL,
  next: string,
  state: string,
): Promise<Response> {
  const user = await getUser(c.env.USERS, email);
  if (!user) {
    clearSession(c);
    return c.html(
      layout(loginHtml({ error: "Unknown user", nonce: cspNonce(c) })),
      401,
    );
  }
  const dest = await ticketDestination(c, user, client, redirect, next, state);
  if ("error" in dest) {
    if (dest.error === "secret") {
      return c.text("AUTH_JWT_SECRET is not set", 500);
    }
    return c.html(layout(forbiddenHtml(), { email: user.email }), 403);
  }
  return c.redirect(dest.url);
}

async function continueAfterAuth(
  c: AuthContext,
  user: User,
  opts: {
    next: string;
    client: string;
    redirect: string;
    state?: string;
    json?: boolean;
    passkey?: boolean;
  },
): Promise<Response> {
  await setSessionCookie(c, {
    sub: user.email,
    aud: "auth",
    perms: user.permissions,
    typ: "session",
    iat: 0,
    exp: 0,
    ...(opts.passkey ? { amr: ["passkey"] } : {}),
  });
  let dest = authLanding(opts.next);
  if (isAuthClientId(opts.client) && opts.client !== "auth" && opts.redirect) {
    const url = parseRedirect(opts.redirect);
    if (
      url &&
      originAllowed(opts.client, url.origin, new URL(c.req.url).origin)
    ) {
      // Redeemable only at the app callback, never an arbitrary path on that origin.
      const callback = new URL("/auth/callback", url.origin);
      const ticketed = await ticketDestination(
        c,
        user,
        opts.client,
        callback,
        opts.next,
        opts.state ?? "",
      );
      if ("error" in ticketed) {
        if (ticketed.error === "secret") {
          return opts.json
            ? c.json({ error: "Server misconfigured (AUTH_JWT_SECRET)" }, 500)
            : c.text("AUTH_JWT_SECRET is not set", 500);
        }
        return opts.json
          ? c.json({ error: "Forbidden" }, 403)
          : c.html(layout(forbiddenHtml(), { email: user.email }), 403);
      }
      dest = ticketed.url;
    }
  }
  if (opts.json) {
    return c.json({ ok: true, redirect: dest });
  }
  return c.redirect(dest);
}

function jsonError(
  c: AuthContext,
  error: string,
  status: 400 | 401 | 429 | 500 = 400,
) {
  return c.json({ error }, status);
}

function cspNonce(c: AuthContext): string {
  return c.get("cspNonce") ?? "";
}

const requireAdmin = requireLocalAuth("auth:admin", async (c, email) => {
  const user = await getUser((c as AuthContext).env.USERS, email);
  if (!user) {
    return null;
  }
  return { permissions: user.permissions };
});

app.get("/health", (c) => c.text("healthy"));

app.get("/.well-known/openid-configuration", oauthDiscovery);
app.get("/.well-known/oauth-authorization-server", oauthDiscovery);
app.get("/oauth/jwks", oauthJwks);
app.get("/oauth/authorize", oauthAuthorizeGet);
app.post("/oauth/authorize", oauthAuthorizePost);
app.post("/oauth/token", oauthToken);
app.post("/oauth/register", oauthRegister);
app.get("/oauth/userinfo", oauthUserinfo);
app.get("/oauth/apps", requireAdmin, oauthAppsGet);
app.post("/oauth/apps", requireAdmin, oauthAppsPost);
app.post("/oauth/apps/:id/delete", requireAdmin, oauthAppsDelete);
app.post("/oauth/http-hosts", requireAdmin, oauthHttpHostsAdd);
app.post("/oauth/http-hosts/delete", requireAdmin, oauthHttpHostsDelete);

app.get("/", requireAdmin, async (c) => {
  const users = await listUsers(c.env.USERS);
  return page(c, usersIndexHtml(users));
});

app.get("/me", requireLocalSession(), async (c) => {
  const id = await getIdentity(c, "auth");
  if (!id) {
    return c.redirect("/login?next=%2Fme");
  }
  const user = await getUser(c.env.USERS, id.sub);
  if (!user) {
    clearSession(c);
    return c.redirect("/login?next=%2Fme");
  }
  return page(
    c,
    meHtml({
      email: user.email,
      permissions: user.permissions,
      hasPasskey: Boolean(user.passkey),
      nonce: cspNonce(c),
    }),
    { title: "Me" },
  );
});

app.get("/audit", requireAdmin, async (c) => {
  try {
    const { events, nextCursor } = await listAudit(c.env.AUDIT, {
      cursor: c.req.query("cursor"),
    });
    return page(c, auditHtml(events, { nextCursor }), { title: "Audit" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("audit list failed", err);
    return page(c, `<h2>Audit log</h2>${flash("error", escapeHtml(msg))}`, {
      title: "Audit",
    });
  }
});

app.get("/login", async (c) => {
  const client = c.req.query("client") ?? "";
  const redirect = c.req.query("redirect") ?? "";
  const state = loginState(c.req.query("state"));
  const isApp =
    isAuthClientId(client) && client !== "auth" && Boolean(redirect);
  const next = isApp
    ? appLanding(c.req.query("next"))
    : authLanding(c.req.query("next"));
  const id = await getIdentity(c, "auth");
  if (id) {
    if (isApp) {
      const params = new URLSearchParams({ client, redirect, next });
      if (state) {
        params.set("state", state);
      }
      return c.redirect(`/authorize?${params.toString()}`);
    }
    return c.redirect(next);
  }
  return c.html(
    layout(
      loginHtml({
        next,
        client,
        redirect,
        state,
        nonce: cspNonce(c),
      }),
    ),
  );
});

app.post("/login", async (c) => {
  const body = await c.req.parseBody({ all: true });
  const email = normalizeEmail(asString(body.email));
  const password = asString(body.password);
  const client = asString(body.client);
  const redirect = asString(body.redirect);
  const state = loginState(asString(body.state));
  const isApp =
    isAuthClientId(client) && client !== "auth" && Boolean(redirect);
  const next = isApp
    ? appLanding(asString(body.next))
    : authLanding(asString(body.next));
  const show = (error: string, status: 401 | 429 | 500 = 401) =>
    c.html(
      layout(
        loginHtml({
          next,
          client,
          redirect,
          state,
          error,
          nonce: cspNonce(c),
        }),
      ),
      status,
    );

  const secret = getJwtSecret(c);
  if (!secret) {
    return show("Server misconfigured (AUTH_JWT_SECRET)", 500);
  }
  const meta = auditMeta(c);
  if (await loginLimited(c.env.USERS, meta.ip, email)) {
    await writeAudit(c.env.AUDIT, {
      type: "login.failure",
      email,
      detail: "rate-limit",
      ...meta,
    });
    return show("Too many attempts. Try again in a few minutes.", 429);
  }
  const user = await getUser(c.env.USERS, email);
  if (!user || !password) {
    await noteLoginFailure(c.env.USERS, meta.ip, email);
    await writeAudit(c.env.AUDIT, {
      type: "login.failure",
      email,
      ...meta,
    });
    return show("Invalid credentials");
  }
  const ok = await bcrypt.compare(password, user.hashedPassword);
  if (!ok) {
    await noteLoginFailure(c.env.USERS, meta.ip, email);
    await writeAudit(c.env.AUDIT, {
      type: "login.failure",
      email,
      ...meta,
    });
    return show("Invalid credentials");
  }
  await noteLoginSuccess(c.env.USERS, meta.ip, user.email);
  await writeAudit(c.env.AUDIT, {
    type: "login.success",
    email: user.email,
    ...meta,
  });
  return continueAfterAuth(c, user, { next, client, redirect, state });
});

app.post("/login/passkey/options", async (c) => {
  const secret = getJwtSecret(c);
  if (!secret) {
    return jsonError(c, "Server misconfigured (AUTH_JWT_SECRET)", 500);
  }
  const rp = webAuthnRp(c.req.url);
  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    userVerification: "required",
  });
  await setChallengeCookie(c, secret, {
    purpose: "login",
    challenge: options.challenge,
  });
  return c.json({ options });
});

app.post("/login/passkey", async (c) => {
  const secret = getJwtSecret(c);
  if (!secret) {
    return jsonError(c, "Server misconfigured (AUTH_JWT_SECRET)", 500);
  }
  const meta = auditMeta(c);
  const limited = async (email: string) => {
    await writeAudit(c.env.AUDIT, {
      type: "login.failure",
      email,
      detail: "rate-limit",
      ...meta,
    });
    clearChallengeCookie(c);
    return jsonError(c, "Too many attempts. Try again in a few minutes.", 429);
  };
  if (await loginLimited(c.env.USERS, meta.ip, "")) {
    return limited("");
  }
  const fail = async (email: string) => {
    await noteLoginFailure(c.env.USERS, meta.ip, email);
    await writeAudit(c.env.AUDIT, {
      type: "login.failure",
      email,
      detail: "passkey",
      ...meta,
    });
    clearChallengeCookie(c);
    return jsonError(c, "Passkey login failed", 401);
  };

  let body: {
    credential?: { id?: string };
    next?: string;
    client?: string;
    redirect?: string;
    state?: string;
  };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return jsonError(c, "Invalid JSON");
  }

  const challenge = await readChallengeCookie(c, secret);
  if (!challenge || challenge.purpose !== "login") {
    return fail("");
  }

  const credentialId =
    typeof body.credential?.id === "string" ? body.credential.id : "";
  const email = await getEmailByPasskeyId(c.env.USERS, credentialId);
  if (!email) {
    return fail("");
  }
  const user = await getUser(c.env.USERS, email);
  if (!user?.passkey || user.passkey.id !== credentialId) {
    return fail(email);
  }

  const rp = webAuthnRp(c.req.url);
  try {
    const verified = await verifyAuthenticationResponse({
      response: body.credential as Parameters<
        typeof verifyAuthenticationResponse
      >[0]["response"],
      expectedChallenge: challenge.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      credential: {
        id: user.passkey.id,
        publicKey: b64urlToBytes(user.passkey.publicKey),
        counter: user.passkey.counter,
        transports: user.passkey.transports,
      },
      requireUserVerification: true,
    });
    if (!verified.verified) {
      return fail(user.email);
    }
    await replaceUserPasskey(c.env.USERS, user, {
      ...user.passkey,
      counter: verified.authenticationInfo.newCounter,
    });
  } catch {
    return fail(user.email);
  }

  clearChallengeCookie(c);
  await noteLoginSuccess(c.env.USERS, meta.ip, user.email);
  await writeAudit(c.env.AUDIT, {
    type: "login.success",
    email: user.email,
    detail: "passkey",
    ...meta,
  });
  const client = asString(body.client);
  const redirect = asString(body.redirect);
  const state = loginState(asString(body.state));
  const isApp =
    isAuthClientId(client) && client !== "auth" && Boolean(redirect);
  const next = isApp
    ? appLanding(asString(body.next))
    : authLanding(asString(body.next));
  return continueAfterAuth(c, user, {
    next,
    client,
    redirect,
    state,
    json: true,
    passkey: true,
  });
});

app.post("/passkeys/register/options", async (c) => {
  const id = await getIdentity(c, "auth");
  if (!id) {
    return jsonError(c, "Not signed in", 401);
  }
  const secret = getJwtSecret(c);
  if (!secret) {
    return jsonError(c, "Server misconfigured (AUTH_JWT_SECRET)", 500);
  }
  const user = await getUser(c.env.USERS, id.sub);
  if (!user) {
    return jsonError(c, "Unknown user", 401);
  }
  const rp = webAuthnRp(c.req.url);
  const options = await generateRegistrationOptions({
    rpName: rp.rpName,
    rpID: rp.rpID,
    userName: user.email,
    userDisplayName: user.email,
    userID: await userHandle(user.email),
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    excludeCredentials: user.passkey
      ? [{ id: user.passkey.id, transports: user.passkey.transports }]
      : [],
  });
  await setChallengeCookie(c, secret, {
    purpose: "register",
    challenge: options.challenge,
    sub: user.email,
  });
  return c.json({ options });
});

app.post("/passkeys/register", async (c) => {
  const id = await getIdentity(c, "auth");
  if (!id) {
    return jsonError(c, "Not signed in", 401);
  }
  const secret = getJwtSecret(c);
  if (!secret) {
    return jsonError(c, "Server misconfigured (AUTH_JWT_SECRET)", 500);
  }
  let body: { credential?: unknown };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return jsonError(c, "Invalid JSON");
  }
  const challenge = await readChallengeCookie(c, secret);
  if (
    !challenge ||
    challenge.purpose !== "register" ||
    challenge.sub !== id.sub
  ) {
    clearChallengeCookie(c);
    return jsonError(c, "Could not register passkey", 400);
  }
  const user = await getUser(c.env.USERS, id.sub);
  if (!user) {
    clearChallengeCookie(c);
    return jsonError(c, "Unknown user", 401);
  }
  const rp = webAuthnRp(c.req.url);
  try {
    const verified = await verifyRegistrationResponse({
      response: body.credential as Parameters<
        typeof verifyRegistrationResponse
      >[0]["response"],
      expectedChallenge: challenge.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
    });
    if (!verified.verified || !verified.registrationInfo) {
      clearChallengeCookie(c);
      return jsonError(c, "Could not register passkey", 400);
    }
    const cred = verified.registrationInfo.credential;
    await replaceUserPasskey(c.env.USERS, user, {
      id: cred.id,
      publicKey: bytesToB64url(cred.publicKey),
      counter: cred.counter,
      ...(cred.transports && cred.transports.length > 0
        ? { transports: cred.transports }
        : {}),
    });
  } catch {
    clearChallengeCookie(c);
    return jsonError(c, "Could not register passkey", 400);
  }
  clearChallengeCookie(c);
  await writeAudit(c.env.AUDIT, {
    type: "passkey.register",
    email: user.email,
    actor: user.email,
    detail: user.passkey ? "replace" : "create",
    ...auditMeta(c),
  });
  return c.json({ ok: true });
});

app.post("/passkeys/delete", async (c) => {
  const id = await getIdentity(c, "auth");
  if (!id) {
    return c.redirect("/login?next=%2Fme");
  }
  const user = await getUser(c.env.USERS, id.sub);
  if (!user) {
    clearSession(c);
    return c.redirect("/login?next=%2Fme");
  }
  if (user.passkey) {
    await replaceUserPasskey(c.env.USERS, user, undefined);
    await writeAudit(c.env.AUDIT, {
      type: "passkey.delete",
      email: user.email,
      actor: user.email,
      ...auditMeta(c),
    });
  }
  return c.redirect("/me");
});

app.get("/auth/callback", (c) => handleCallback(c, "auth"));

app.get("/authorize", async (c) => {
  const clientRaw = c.req.query("client") ?? "";
  const redirectRaw = c.req.query("redirect") ?? "";
  const state = loginState(c.req.query("state"));

  // No app client (or client=auth without a callback) → log into this admin UI.
  const dest = parseRedirect(redirectRaw);
  const isAppAuthorize =
    isAuthClientId(clientRaw) &&
    clientRaw !== "auth" &&
    dest !== null &&
    dest.pathname === "/auth/callback";
  if (!isAppAuthorize) {
    const next = authLanding(c.req.query("next"));
    const id = await getIdentity(c, "auth");
    if (id) {
      return c.redirect(next);
    }
    return c.redirect(`/login?next=${encodeURIComponent(next)}`);
  }
  const next = appLanding(c.req.query("next"));
  if (!originAllowed(clientRaw, dest.origin, new URL(c.req.url).origin)) {
    return c.text("Redirect origin not allowed", 400);
  }
  const id = await getIdentity(c, "auth");
  if (!id) {
    const params = new URLSearchParams({
      client: clientRaw,
      redirect: dest.toString(),
      next,
    });
    if (state) {
      params.set("state", state);
    }
    return c.redirect(`/login?${params.toString()}`);
  }
  return finishAuthorize(c, id.sub, clientRaw, dest, next, state);
});

app.get("/logout", async (c) => {
  const secret = getJwtSecret(c);
  const token = c.req.query("token") ?? "";
  const payload =
    secret && token
      ? await verifyAuthToken(secret, token, { aud: "auth", typ: "logout" })
      : null;
  if (!payload) {
    return c.text("Invalid logout", 400);
  }
  clearSession(c);
  await writeAudit(c.env.AUDIT, {
    type: "logout",
    email: payload.sub,
    ...auditMeta(c),
  });
  const redirect = c.req.query("redirect");
  const dest = redirect ? parseRedirect(redirect) : null;
  if (dest) {
    const allowed = redirectOriginAllowed(
      dest.origin,
      new URL(c.req.url).origin,
    );
    if (allowed) {
      return c.redirect(dest.toString());
    }
  }
  return c.redirect("/login");
});

app.post("/logout", async (c) => {
  const id = await getIdentity(c, "auth");
  if (id) {
    await writeAudit(c.env.AUDIT, {
      type: "logout",
      email: id.sub,
      ...auditMeta(c),
    });
  }
  clearSession(c);
  return c.redirect("/login");
});

app.get("/users/new", requireAdmin, async (c) => {
  return page(c, userNewHtml(), { title: "New user" });
});

app.post("/users/new", requireAdmin, async (c) => {
  const body = await c.req.parseBody({ all: true });
  const email = normalizeEmail(asString(body.email));
  const password = asString(body.password);
  const permissions = sanitizePermissions(asStringArray(body.permissions));
  if (!isValidEmail(email)) {
    return page(c, userNewHtml({ email, error: "Invalid email" }), {
      title: "New user",
    });
  }
  if (password.length < 8) {
    return page(c, userNewHtml({ email, error: "Password too short" }), {
      title: "New user",
    });
  }
  if (await getUser(c.env.USERS, email)) {
    return page(c, userNewHtml({ email, error: "User already exists" }), {
      title: "New user",
    });
  }
  await putUser(c.env.USERS, {
    email,
    hashedPassword: await bcrypt.hash(password, 10),
    permissions,
  });
  const actor = (await getIdentity(c, "auth"))?.sub ?? "";
  await writeAudit(c.env.AUDIT, {
    type: "user.create",
    email,
    actor,
    ...auditMeta(c),
  });
  return c.redirect("/");
});

app.get("/users/:email", requireAdmin, async (c) => {
  const email = decodeURIComponent(c.req.param("email") ?? "");
  const user = await getUser(c.env.USERS, email);
  if (!user) {
    return page(c, "<h2>Not found</h2>", { title: "404" });
  }
  return page(c, userEditHtml(user, { nonce: cspNonce(c) }), {
    title: user.email,
  });
});

app.post("/users/:email/permissions", requireAdmin, async (c) => {
  const email = decodeURIComponent(c.req.param("email") ?? "");
  const user = await getUser(c.env.USERS, email);
  if (!user) {
    return page(c, "<h2>Not found</h2>");
  }
  const body = await c.req.parseBody({ all: true });
  const permissions = sanitizePermissions(asStringArray(body.permissions));
  if (
    user.permissions.includes("auth:admin") &&
    !permissions.includes("auth:admin") &&
    (await countAuthAdmins(c.env.USERS)) <= 1
  ) {
    return page(
      c,
      userEditHtml(user, {
        error: "Cannot remove the last auth:admin",
        nonce: cspNonce(c),
      }),
      { title: user.email },
    );
  }
  await putUser(c.env.USERS, { ...user, permissions });
  if (user.permissions.join(",") !== permissions.join(",")) {
    await writeAudit(c.env.AUDIT, {
      type: "user.permissions",
      email: user.email,
      actor: (await getIdentity(c, "auth"))?.sub ?? "",
      detail: `${user.permissions.join(", ") || "—"} → ${permissions.join(", ") || "—"}`,
      ...auditMeta(c),
    });
  }
  return c.redirect(`/users/${encodeURIComponent(user.email)}`);
});

app.post("/users/:email/password", requireAdmin, async (c) => {
  const email = decodeURIComponent(c.req.param("email") ?? "");
  const user = await getUser(c.env.USERS, email);
  if (!user) {
    return page(c, "<h2>Not found</h2>");
  }
  const body = await c.req.parseBody();
  const password = asString(body.password);
  if (password.length < 8) {
    return page(c, userEditHtml(user, { error: "Password too short", nonce: cspNonce(c) }), {
      title: user.email,
    });
  }
  await putUser(c.env.USERS, {
    ...user,
    hashedPassword: await bcrypt.hash(password, 10),
  });
  await writeAudit(c.env.AUDIT, {
    type: "user.password",
    email: user.email,
    actor: (await getIdentity(c, "auth"))?.sub ?? "",
    ...auditMeta(c),
  });
  return c.redirect(`/users/${encodeURIComponent(user.email)}`);
});

app.post("/users/:email/delete", requireAdmin, async (c) => {
  const email = decodeURIComponent(c.req.param("email") ?? "");
  const user = await getUser(c.env.USERS, email);
  if (!user) {
    return page(c, "<h2>Not found</h2>");
  }
  if (
    user.permissions.includes("auth:admin") &&
    (await countAuthAdmins(c.env.USERS)) <= 1
  ) {
    return page(
      c,
      userEditHtml(user, {
        error: "Cannot delete the last auth:admin",
        nonce: cspNonce(c),
      }),
      { title: user.email },
    );
  }
  await deleteUser(c.env.USERS, email);
  await writeAudit(c.env.AUDIT, {
    type: "user.delete",
    email: user.email,
    actor: (await getIdentity(c, "auth"))?.sub ?? "",
    ...auditMeta(c),
  });
  return c.redirect("/");
});

app.notFound(async (c) => {
  const id = await getIdentity(c, "auth");
  return c.html(layout("<h2>Not found</h2>", { email: id?.sub }), 404);
});

export { app };

export default {
  async fetch(
    request: Request,
    env: Bindings,
    ctx: ExecutionContext,
  ): Promise<Response> {
    return app.fetch(request, env, ctx);
  },
};
