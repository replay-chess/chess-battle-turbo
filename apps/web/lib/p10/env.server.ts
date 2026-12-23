// Every Phase 10 web environment read (phase-10 plan §7.10, §7.11; build plan WP0-CONTRACTS; interface check §0.31).
// Server-only and pure: `p10WebEnv(env)` takes the environment as an argument (default process.env), so the guards are
// unit-tested without touching process.env, and a P10 route reads its settings from here, never from process.env.
//
// Names (values only in the deployment's env, never in git):
//   NEXT_PUBLIC_VAPID_PUBLIC_KEY  the VAPID public key the browser subscribes with (base64url, 65-byte P-256 point)
//   UNSUBSCRIBE_SECRET            HMAC key of the one-click unsubscribe links (ME-17), ≥ 32 characters
//   PUSH_CLICK_SECRET             HMAC key of the push-click beacons (ME-18), ≥ 32 characters
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY   the R2 token (all three or none)
//   R2_BUCKET                     the public media bucket (avatars)
//   R2_PRIVATE_BUCKET             the private bucket (data exports, `exports/`)
//   R2_ENDPOINT                   a local S3-compatible fake for tests (test-hook registry `r2-endpoint`): read only with
//                                 test hooks (testHooksEnabled), ignored everywhere else, so it is inert in production
//   NEXT_PUBLIC_MEDIA_URL         the public base of the media bucket (avatar URLs)
//   ACCOUNT_DATA_KEYS             `kid:base64key,…` (32-byte keys, the first one seals): AccountDeletion.emailEnc
//                                 (the plan's LINK_TOKEN_KEYS fallback; P4 stores no Lichess token)
//   PAUSE_MODE                    `defer` (default) | `provider` (the provider's own pause) | `off` (no pause offer), D6
// Error messages name the variable and the problem, never a value.
import "server-only";
import type { PauseMode } from "@repo/contracts/http/billing.plain";
import { parsePauseMode } from "@/lib/billing/pause-rules";
import { testHooksEnabled } from "@/lib/env-server";

type Env = Readonly<Record<string, string | undefined>>;

/** A P10 variable the current environment does not accept (thrown at the first read, like ProviderEnvError). */
export class P10EnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "P10EnvError";
  }
}

/** The shortest accepted HMAC secret (32 random bytes as hex or base64 are longer); the worker's ACCOUNT_SECRET_MIN_LENGTH. */
export const P10_SECRET_MIN_LENGTH = 32;

export type R2Settings = {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Public media bucket (avatars); null until set. */
  bucket: string | null;
  /** Private bucket (exports); null until set. */
  privateBucket: string | null;
  /** `https://<account>.r2.cloudflarestorage.com`, or the test fake (R2_ENDPOINT, hooks only). */
  endpoint: string;
};

export type AccountDataKey = { kid: string; key: Buffer };

export type P10WebEnv = {
  /** null: Web Push is not configured (the Notifications screen offers email only). */
  vapidPublicKey: string | null;
  /** null: ME-17 answers `not_configured`. */
  unsubscribeSecret: string | null;
  /** null: ME-18 answers `not_configured`. */
  pushClickSecret: string | null;
  /** null: avatar uploads and export downloads are not configured. */
  r2: R2Settings | null;
  /** Public base of the media bucket, no trailing slash; null when unset. */
  mediaUrl: string | null;
  /** First = the sealing key; empty = deletion stores no encrypted email. */
  accountDataKeys: AccountDataKey[];
  pauseMode: PauseMode;
};

const isProduction = (env: Env) => env.NEXT_PUBLIC_APP_ENV === "production" || env.APP_ENV === "production";

function str(env: Env, name: string): string | null {
  const v = env[name]?.trim();
  return v ? v : null;
}

function secret(env: Env, name: string): string | null {
  const v = str(env, name);
  if (v !== null && v.length < P10_SECRET_MIN_LENGTH) throw new P10EnvError(`${name} must be at least ${P10_SECRET_MIN_LENGTH} characters`);
  return v;
}

function httpUrl(env: Env, name: string): string | null {
  const raw = str(env, name);
  if (raw === null) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new P10EnvError(`${name} is not a URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new P10EnvError(`${name} must be http(s)`);
  if (url.username || url.password) throw new P10EnvError(`${name} must not carry credentials`);
  if (url.search || url.hash) throw new P10EnvError(`${name} must not carry a query or fragment`);
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/** The VAPID public key: base64url of an uncompressed P-256 point (65 bytes, first byte 0x04). */
function vapidPublicKey(env: Env): string | null {
  const v = str(env, "NEXT_PUBLIC_VAPID_PUBLIC_KEY");
  if (v === null) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(v)) throw new P10EnvError("NEXT_PUBLIC_VAPID_PUBLIC_KEY must be unpadded base64url");
  const bytes = Buffer.from(v, "base64url");
  if (bytes.length !== 65 || bytes[0] !== 0x04) throw new P10EnvError("NEXT_PUBLIC_VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 key");
  return v;
}

/** Parses ACCOUNT_DATA_KEYS (`kid:base64key,…`), the format of the worker's parseAccountDataKeys. */
export function parseAccountDataKeys(value: string | null): AccountDataKey[] {
  if (value === null) return [];
  const out: AccountDataKey[] = [];
  const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
  parts.forEach((part, i) => {
    const colon = part.indexOf(":");
    const kid = colon > 0 ? part.slice(0, colon) : "";
    const raw = colon > 0 ? part.slice(colon + 1) : "";
    if (!/^[a-z0-9]{1,16}$/.test(kid)) throw new P10EnvError(`ACCOUNT_DATA_KEYS entry ${i + 1}: the kid must be 1-16 chars of a-z, 0-9`);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new P10EnvError(`ACCOUNT_DATA_KEYS entry ${i + 1}: the key is not base64`);
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) throw new P10EnvError(`ACCOUNT_DATA_KEYS entry ${i + 1}: the key must be 32 bytes`);
    if (out.some((k) => k.kid === kid)) throw new P10EnvError(`ACCOUNT_DATA_KEYS entry ${i + 1}: duplicate kid`);
    out.push({ kid, key });
  });
  return out;
}

function r2Settings(env: Env): R2Settings | null {
  const names = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"] as const;
  const [accountId, accessKeyId, secretAccessKey] = names.map((n) => str(env, n));
  const set = [accountId, accessKeyId, secretAccessKey].filter((v) => v !== null).length;
  if (set !== 0 && set !== 3) throw new P10EnvError("R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY go together");
  // The test hook (registry `r2-endpoint`): read only where testHooksEnabled(), so a production build (prod-guard starts
  // one with it set) and a dev deploy without ALLOW_TEST_HOOKS never even parse it.
  const endpoint = testHooksEnabled(env) && !isProduction(env) ? httpUrl(env, "R2_ENDPOINT") : null;
  if (!accountId || !accessKeyId || !secretAccessKey) return null;
  if (!/^[A-Za-z0-9-]{1,64}$/.test(accountId)) throw new P10EnvError("R2_ACCOUNT_ID must be the account id");
  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket: str(env, "R2_BUCKET"),
    privateBucket: str(env, "R2_PRIVATE_BUCKET"),
    endpoint: endpoint ?? `https://${accountId}.r2.cloudflarestorage.com`,
  };
}

/** Every P10 web setting; throws P10EnvError on a malformed value (never echoing it). */
export function p10WebEnv(env: Env = process.env): P10WebEnv {
  return {
    vapidPublicKey: vapidPublicKey(env),
    unsubscribeSecret: secret(env, "UNSUBSCRIBE_SECRET"),
    pushClickSecret: secret(env, "PUSH_CLICK_SECRET"),
    r2: r2Settings(env),
    mediaUrl: httpUrl(env, "NEXT_PUBLIC_MEDIA_URL"),
    accountDataKeys: parseAccountDataKeys(str(env, "ACCOUNT_DATA_KEYS")),
    pauseMode: parsePauseMode(env.PAUSE_MODE),
  };
}

/** What a boot or health line may say about the P10 settings: names and states only, never a value. */
export function describeP10WebEnv(s: P10WebEnv): Record<string, string> {
  return {
    push: s.vapidPublicKey ? "configured" : "off",
    unsubscribe: s.unsubscribeSecret ? "configured" : "off",
    pushClick: s.pushClickSecret ? "configured" : "off",
    r2: s.r2 ? (s.r2.endpoint.endsWith(".r2.cloudflarestorage.com") ? "r2" : "fake") : "off",
    privateBucket: s.r2?.privateBucket ? "set" : "unset",
    mediaUrl: s.mediaUrl ? "set" : "unset",
    accountDataKeys: String(s.accountDataKeys.length),
    pauseMode: s.pauseMode,
  };
}
