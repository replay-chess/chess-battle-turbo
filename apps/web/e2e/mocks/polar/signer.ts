// Standard Webhooks signing for the fake and the e2e webhook fixture (fixtures/billing-webhook.ts). Written from the
// spec (github.com/standard-webhooks/standard-webhooks spec/standard-webhooks.md), not from the app's verifier, so a
// spec that passes proves the two agree independently:
//
//   signed content   `${webhook-id}.${webhook-timestamp}.${body}`
//   key              the base64-decoded part after `whsec_` (the endpoint secret Polar generates since 2026-09-08)
//   header           `webhook-signature: v1,<base64 HMAC-SHA256(key, signed content)>`
//
// Polar adds `webhook-api-version` (the endpoint's pinned version). The unit test checks the spec's published vector.
import { createHmac, randomBytes } from "node:crypto";
import { FAKE_API_VERSION } from "./catalog";

/** The HMAC key of a `whsec_<base64>` secret. Throws on an empty or prefix-less secret: never sign with nothing. */
export function signingKey(secret: string): Buffer {
  if (!secret.startsWith("whsec_")) throw new Error("webhook secret must look like whsec_<base64>");
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  if (key.length === 0) throw new Error("empty webhook secret");
  return key;
}

/** `v1,<base64 HMAC-SHA256>` of `${id}.${timestamp}.${body}`. */
export function signature(secret: string, id: string, timestampSec: number, body: string): string {
  const mac = createHmac("sha256", signingKey(secret)).update(`${id}.${timestampSec}.${body}`, "utf8").digest("base64");
  return `v1,${mac}`;
}

/** A fresh delivery id (Polar's are `msg_` + base62-ish; never contains a full stop). */
export function newWebhookId(): string {
  return `msg_${randomBytes(18).toString("base64url").replace(/[-_]/g, "x")}`;
}

/** A random endpoint secret (`whsec_` + 32 random bytes, base64), as Polar generates them. */
export function newWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

export type SignedHeaders = Record<string, string> & {
  "webhook-id": string;
  "webhook-timestamp": string;
  "webhook-signature": string;
};

/** The headers of one delivery attempt. `apiVersion: null` leaves the version header out. */
export function signedHeaders(
  secret: string,
  body: string,
  opts: { id?: string; at?: Date; apiVersion?: string | null } = {},
): SignedHeaders {
  const id = opts.id ?? newWebhookId();
  const ts = Math.floor((opts.at ?? new Date()).getTime() / 1000);
  const apiVersion = opts.apiVersion === undefined ? FAKE_API_VERSION : opts.apiVersion;
  return {
    "content-type": "application/json",
    "webhook-id": id,
    "webhook-timestamp": String(ts),
    "webhook-signature": signature(secret, id, ts, body),
    ...(apiVersion ? { "webhook-api-version": apiVersion } : {}),
  };
}
