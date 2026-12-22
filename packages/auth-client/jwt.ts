export type TokenTyp = "ticket" | "session" | "logout";

export type AuthPayload = {
  sub: string;
  aud: string;
  perms: string[];
  typ: TokenTyp;
  iat: number;
  exp: number;
  /** How the auth.tobys.cloud session was established. */
  amr?: string[];
};

const enc = new TextEncoder();

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u8) {
    s += String.fromCharCode(b);
  }
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlJson(obj: unknown): string {
  return b64url(enc.encode(JSON.stringify(obj)));
}

function fromB64url(s: string): ArrayBuffer | null {
  try {
    const pad = "=".repeat((4 - (s.length % 4)) % 4);
    const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out.buffer;
  } catch {
    return null;
  }
}

function webcrypto(): Crypto {
  // Workers types expose `crypto` as a global, not on `typeof globalThis`.
  const c = (globalThis as unknown as { crypto?: Crypto }).crypto;
  if (!c?.subtle) {
    throw new Error("Web Crypto API is not available");
  }
  return c;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return webcrypto().subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signAuthToken(
  secret: string,
  payload: AuthPayload,
): Promise<string> {
  const header = b64urlJson({ alg: "HS256", typ: "JWT" });
  const body = b64urlJson(payload);
  const data = `${header}.${body}`;
  const key = await hmacKey(secret);
  const sig = await webcrypto().subtle.sign("HMAC", key, enc.encode(data));
  return `${data}.${b64url(sig)}`;
}

export async function verifyAuthToken(
  secret: string,
  token: string,
  opts: { aud: string; typ: TokenTyp },
): Promise<AuthPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [header, body, sig] = parts;
  const data = `${header}.${body}`;
  const key = await hmacKey(secret);
  const signature = fromB64url(sig);
  if (!signature) {
    return null;
  }
  const ok = await webcrypto().subtle.verify(
    "HMAC",
    key,
    signature,
    enc.encode(data),
  );
  if (!ok) {
    return null;
  }
  let payload: AuthPayload;
  try {
    const raw = fromB64url(body);
    if (!raw) {
      return null;
    }
    payload = JSON.parse(new TextDecoder().decode(raw)) as AuthPayload;
  } catch {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp <= now) {
    return null;
  }
  if (payload.aud !== opts.aud || payload.typ !== opts.typ) {
    return null;
  }
  if (typeof payload.sub !== "string" || !Array.isArray(payload.perms)) {
    return null;
  }
  return payload;
}

export function issuePayload(
  email: string,
  aud: string,
  perms: string[],
  typ: TokenTyp,
  ttlSec: number,
  amr?: string[],
): AuthPayload {
  const iat = Math.floor(Date.now() / 1000);
  return {
    sub: email,
    aud,
    perms,
    typ,
    iat,
    exp: iat + ttlSec,
    ...(amr && amr.length > 0 ? { amr } : {}),
  };
}

export const TICKET_TTL_SEC = 120;
export const SESSION_TTL_SEC = 86400;
export const LOGOUT_TTL_SEC = 60;
