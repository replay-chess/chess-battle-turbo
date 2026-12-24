// Is this push really from our Pub/Sub subscription? Google signs an OIDC token for the service account named on the
// subscription and sends it as `Authorization: Bearer`. Checked before the body is read: signature against Google's
// published keys, issuer, our audience, that service account, and the time.
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import { storeRequest } from "../http";

const KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const SKEW_SEC = 60;
/** Google rotates the keys every few days and publishes a new one well before using it. */
const KEYS_TTL_MS = 60 * 60_000;
/** A token naming an unknown key asks Google again at most this often, whoever sends it. */
const KEYS_MIN_REFETCH_MS = 60_000;

export type OidcProblem = "missing" | "malformed" | "key" | "signature" | "claims" | "expired";
export class GoogleOidcError extends Error {
  constructor(readonly problem: OidcProblem) {
    super(`Google push token refused: ${problem}`);
    this.name = "GoogleOidcError";
  }
}

let cache: { keys: Map<string, KeyObject>; at: number } | null = null;

/** Test seam: forget the published keys. */
export function resetGoogleKeys(): void {
  cache = null;
}

async function keyOf(kid: string, nowMs: number): Promise<KeyObject | null> {
  const age = cache ? nowMs - cache.at : Number.POSITIVE_INFINITY;
  if (!cache || age > KEYS_TTL_MS || (!cache.keys.has(kid) && age > KEYS_MIN_REFETCH_MS)) {
    const body = (await storeRequest("Google keys", KEYS_URL)) as { keys?: (JsonWebKey & { kid?: unknown; kty?: unknown })[] } | null;
    const keys = new Map<string, KeyObject>();
    for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
      if (typeof jwk.kid === "string" && jwk.kty === "RSA") keys.set(jwk.kid, createPublicKey({ key: jwk, format: "jwk" }));
    }
    cache = { keys, at: nowMs };
  }
  return cache.keys.get(kid) ?? null;
}

function json(part: string): Record<string, unknown> {
  try {
    const v = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // refused below
  }
  throw new GoogleOidcError("malformed");
}

/** Throws GoogleOidcError (refuse: 401), or BillingProviderError when Google's keys cannot be read (try again: 503). */
export async function verifyGooglePush(authorization: string | null, expected: { audience: string; serviceAccountEmail: string }, now: Date): Promise<void> {
  const token = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorization ?? "")?.[1];
  if (!token) throw new GoogleOidcError("missing");
  if (token.length > 8_000) throw new GoogleOidcError("malformed");
  const [head, body, sig] = token.split(".") as [string, string, string];
  const header = json(head);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new GoogleOidcError("malformed");
  const claims = json(body);
  // The cheap checks first: a stranger's token never makes us call Google.
  if (!ISSUERS.has(String(claims.iss)) || claims.aud !== expected.audience) throw new GoogleOidcError("claims");
  if (claims.email !== expected.serviceAccountEmail || claims.email_verified !== true) throw new GoogleOidcError("claims");
  const nowSec = now.getTime() / 1000;
  if (typeof claims.exp !== "number" || claims.exp < nowSec - SKEW_SEC) throw new GoogleOidcError("expired");
  if (typeof claims.iat !== "number" || claims.iat > nowSec + SKEW_SEC) throw new GoogleOidcError("expired");
  const key = await keyOf(header.kid, now.getTime());
  if (!key) throw new GoogleOidcError("key");
  if (!verify("RSA-SHA256", Buffer.from(`${head}.${body}`), key, Buffer.from(sig, "base64url"))) throw new GoogleOidcError("signature");
}
