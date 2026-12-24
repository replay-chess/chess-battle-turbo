// Web Push from the worker (phase-10 plan §7.9, §8.11; the VAPID private key never leaves the OCI worker). The payload
// is encrypted (aes128gcm, RFC 8291) and the VAPID JWT signed by `web-push`'s `generateRequestDetails`; the request
// itself goes out through `fetch`, so the same code path delivers to a real push service (https) and, outside
// production, to the local push sink a test serves on a loopback http address (build plan rule 6: no real push).
//
// The payload is the contract's PushPayload: the notification's ref and its signed click (`sig`, PUSH_CLICK_SECRET),
// the kind, a title and a body (first name at most, never an email), a same-origin URL and a tag. ≤ 3 KB.
import { PushPayload, type PushPayload as PushPayloadT } from "@repo/contracts/http/notifications";
import { pushEndpointAllowed, type ApnsEnv, type NotificationKindName, type PushTransport } from "@repo/contracts/http/notifications.plain";
import { DISPATCH_RULES } from "@repo/domain/notify/dispatch-rules";
import { signPushClick } from "@repo/domain/notify/tokens";
import webpush from "web-push";
import type { AccountSettings, AppEnvName } from "../config/env";

export const PUSH_TIMEOUT_MS = 10_000;
/** §7.9: payload ≤ 3 KB (the push services' limit is 4 KB of ciphertext). */
export const PUSH_PAYLOAD_MAX_BYTES = 3_072;
/** The body a 413 answer is retried with (§8.11 "413 → truncate body and retry once"). */
export const PUSH_TRUNCATED_BODY_CHARS = 60;

export interface PushDevice {
  id: string;
  endpoint: string;
  /** How it is reached (`push_subscriptions.transport`); absent = a browser. */
  transport?: PushTransport;
  /** webpush only. */
  p256dh: string | null;
  auth: string | null;
  /** apns only. */
  apnsEnv?: ApnsEnv | null;
  /** apns, fcm: the app the token belongs to. */
  appId?: string | null;
  failures: number;
}

export interface PushContent {
  ref: string;
  kind: NotificationKindName;
  title: string;
  body: string;
  url: string | null;
}

/**
 * The push service's HTTP status, or why there was none. `ours`: the fault is the worker's or the provider's (a refused
 * credential, no connection), not the device's, so the row is tried again and no failure is counted against the device.
 */
export type PushSendStatus = { status: number } | { status: null; error: string; ours?: true };

export interface PushSender {
  /** False: this sender has no transport for the device (it is then left alone). Absent = every device. */
  supports?(device: PushDevice): boolean;
  send(device: PushDevice, content: PushContent, opts?: { truncated?: boolean }): Promise<PushSendStatus>;
}

/**
 * Where a subscription may be sent (the shared rule of @repo/contracts `pushEndpointAllowed`, which the web's ME-9b
 * applies too): a known push service over https; with APP_ENV test or local also the tests' reserved names and the
 * loopback sink (never on the deployed dev or production worker). Anything else is treated as a dead endpoint (the caller deletes it), so a stored row that predates the web's
 * check can never make the worker call an internal host (verify-1 F1).
 */
export function endpointAllowed(endpoint: string, appEnv: AppEnvName): boolean {
  return pushEndpointAllowed(endpoint, { testHosts: appEnv === "test" || appEnv === "local" });
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/** The JSON the service worker receives (`WEB/worker/push.ts`), validated against the contract. */
export function pushPayload(content: PushContent, clickKeys: string, opts: { truncated?: boolean } = {}): PushPayloadT {
  const url = content.url && /^\/(?!\/)/.test(content.url) ? content.url : "/";
  return PushPayload.parse({
    v: 1,
    id: content.ref,
    kind: content.kind,
    title: clip(content.title, 80),
    body: clip(content.body, opts.truncated ? PUSH_TRUNCATED_BODY_CHARS : 240),
    url: clip(url, 300),
    sig: signPushClick(content.ref, clickKeys),
    tag: content.kind === "TEST" ? `test-${content.ref.slice(-6)}` : content.kind.toLowerCase(),
  });
}

export interface WebPushSenderOptions {
  vapid: NonNullable<AccountSettings["vapid"]>;
  pushClickSecret: string;
  appEnv: AppEnvName;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** The real sender: web-push builds the encrypted request, fetch delivers it. */
export class WebPushSender implements PushSender {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: WebPushSenderOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async send(device: PushDevice, content: PushContent, opts: { truncated?: boolean } = {}): Promise<PushSendStatus> {
    if (!endpointAllowed(device.endpoint, this.opts.appEnv) || !device.p256dh || !device.auth) return { status: 410 };
    const payload = JSON.stringify(pushPayload(content, this.opts.pushClickSecret, opts));
    if (Buffer.byteLength(payload, "utf8") > PUSH_PAYLOAD_MAX_BYTES) return { status: 413 };
    let details: ReturnType<typeof webpush.generateRequestDetails>;
    try {
      details = webpush.generateRequestDetails({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, payload, {
        vapidDetails: { subject: this.opts.vapid.subject, publicKey: this.opts.vapid.publicKey, privateKey: this.opts.vapid.privateKey },
        TTL: DISPATCH_RULES[content.kind].pushTtlSec || 60,
        urgency: content.kind === "TOURNAMENT_STARTING" ? "high" : "normal",
        topic: content.kind.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32),
      });
    } catch (error) {
      // A malformed subscription key: the device can never receive anything.
      return { status: null, error: error instanceof Error ? `bad_subscription: ${error.message.slice(0, 80)}` : "bad_subscription" };
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(details.headers)) headers[k] = String(v);
    try {
      // Never follow a redirect: a push service does not answer one, and following it would let an endpoint send the
      // worker on to any URL (plain http and internal hosts included). A 3xx counts as a dead endpoint (410).
      const res = await this.fetchImpl(details.endpoint, {
        method: "POST",
        headers,
        body: details.body ? new Uint8Array(details.body) : null,
        redirect: "manual",
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? PUSH_TIMEOUT_MS),
      });
      await res.arrayBuffer().catch(() => undefined);
      if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) return { status: 410 };
      return { status: res.status };
    } catch (error) {
      return { status: null, error: error instanceof Error ? error.name : "network" };
    }
  }
}
