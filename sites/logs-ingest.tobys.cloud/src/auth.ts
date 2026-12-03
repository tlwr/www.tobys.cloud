import { configured } from "./env";

function bearerToken(header: string | null): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1];
}

/**
 * Compare SHA-256 digests so the check does not short-circuit on a mismatch
 * and does not leak the secret's length.
 */
async function tokensEqual(expected: string, provided: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function authorized(request: Request, expected: string | undefined): Promise<boolean> {
  const secret = configured(expected);
  const provided = bearerToken(request.headers.get("authorization"));
  if (!secret || !provided) return false;
  return tokensEqual(secret, provided);
}
