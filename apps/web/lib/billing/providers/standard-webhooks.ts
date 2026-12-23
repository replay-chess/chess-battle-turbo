// Standard Webhooks verification (https://www.standardwebhooks.com, spec: github.com/standard-webhooks/standard-webhooks
// spec/standard-webhooks.md). Provider-neutral: any adapter whose provider signs this way uses it.
//
//   signed content   `${webhook-id}.${webhook-timestamp}.${raw body}` (the exact bytes received, never re-serialised JSON)
//   signature        base64(HMAC-SHA256(key, signed content)); the header holds one or more space-separated
//                    `v1,<base64>` entries (several during a secret rotation); other version prefixes are ignored
//   key              the secret's bytes: a `whsec_<base64>` secret is base64-decoded; how a provider's secret maps to
//                    the key is the adapter's choice (`secretKey`)
//   timestamp        integer seconds; refused when more than `toleranceSec` away from now in either direction
//
// Every comparison is constant-time (crypto.timingSafeEqual on equal-length digests). Nothing here logs.
import { createHmac, timingSafeEqual } from "node:crypto";

export const DEFAULT_TOLERANCE_SEC = 300;
/** A webhook body larger than this is refused before any HMAC work (billing payloads are a few KiB). */
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

export type StandardWebhookHeaders = { id: string; timestamp: string; signature: string };

export type VerifyFailure = "missing_headers" | "bad_signature" | "stale_timestamp" | "too_large";

/** Reads the three headers (case-insensitive); null when any is missing or blank. */
export function readStandardHeaders(headers: Headers): StandardWebhookHeaders | null {
  const id = headers.get("webhook-id")?.trim() ?? "";
  const timestamp = headers.get("webhook-timestamp")?.trim() ?? "";
  const signature = headers.get("webhook-signature")?.trim() ?? "";
  if (!id || !timestamp || !signature) return null;
  return { id, timestamp, signature };
}

/** The HMAC key of a `whsec_`-prefixed secret (the rest base64-decoded); throws on an empty or undecodable secret. */
export function whsecKey(secret: string): Buffer {
  const raw = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  const key = Buffer.from(raw, "base64");
  if (key.length === 0) throw new Error("empty webhook secret");
  return key;
}

/** base64(HMAC-SHA256(key, `${id}.${timestamp}.${body}`)). */
export function signStandardWebhook(key: Buffer, id: string, timestamp: string, body: string): string {
  return createHmac("sha256", key).update(`${id}.${timestamp}.${body}`, "utf8").digest("base64");
}

/** The `v1,` signatures of a header value (other versions and malformed entries are dropped). */
export function v1Signatures(header: string): Buffer[] {
  const out: Buffer[] = [];
  for (const part of header.split(" ")) {
    const comma = part.indexOf(",");
    if (comma <= 0) continue;
    if (part.slice(0, comma) !== "v1") continue;
    const sig = Buffer.from(part.slice(comma + 1), "base64");
    if (sig.length === 32) out.push(sig);
  }
  return out;
}

/**
 * Verifies one delivery against one or more keys (rotation: the current and the previous secret). Returns null when
 * valid, else the failure. `nowSec` is injected for tests.
 */
export function verifyStandardWebhook(
  rawBody: string,
  headers: StandardWebhookHeaders | null,
  keys: readonly Buffer[],
  nowSec: number,
  toleranceSec: number = DEFAULT_TOLERANCE_SEC,
): VerifyFailure | null {
  if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BODY_BYTES) return "too_large";
  if (!headers) return "missing_headers";
  if (!/^\d{1,12}$/.test(headers.timestamp)) return "stale_timestamp";
  const ts = Number(headers.timestamp);
  if (Math.abs(nowSec - ts) > toleranceSec) return "stale_timestamp";
  const candidates = v1Signatures(headers.signature);
  if (candidates.length === 0) return "bad_signature";
  let ok = false;
  for (const key of keys) {
    const expected = Buffer.from(signStandardWebhook(key, headers.id, headers.timestamp, rawBody), "base64");
    for (const sig of candidates) {
      // Every candidate is compared (no early exit on the first match) so timing does not reveal which one matched.
      if (sig.length === expected.length && timingSafeEqual(sig, expected)) ok = true;
    }
  }
  return ok ? null : "bad_signature";
}
