// Push to the Android app: FCM HTTP v1 (docs/native R9; 10-play-tournaments-social.md §9.5).
//
//   POST https://fcm.googleapis.com/v1/projects/{FCM_PROJECT_ID}/messages:send
//   authorization: Bearer <OAuth access token of the service account, scope firebase.messaging, reused under an hour>
//
// Data-only: the app builds the notification itself (channel, tag, tap intent) in every app state, so there is no
// `notification` block. FCM data values are strings. What an answer means for the device:
//   404 / UNREGISTERED, 400 INVALID_ARGUMENT naming the token   the token is dead → 410 (the dispatcher deletes the row)
//   413, 429, 5xx                                               as the push services' (webpush.ts)
//   401 (once), any other 4xx, no access token, no connection   our own fault: `ours`, no failure for the device
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { DISPATCH_RULES } from "@repo/domain/notify/dispatch-rules";
import type { AccountSettings } from "../config/env";
import { TIME_SENSITIVE_KINDS } from "./apns";
import { PUSH_TIMEOUT_MS, pushPayload, type PushContent, type PushDevice, type PushSender, type PushSendStatus } from "./webpush";

export const FCM_ORIGIN = "https://fcm.googleapis.com";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
/** FCM's limit for the data of a message. */
export const FCM_DATA_MAX_BYTES = 4_096;
/** An access token is replaced this long before it ends. */
const TOKEN_MARGIN_MS = 5 * 60_000;

type FcmSettings = NonNullable<AccountSettings["fcm"]>;

const b64url = (v: string) => Buffer.from(v).toString("base64url");

/** The signed assertion a service account exchanges for an access token (RFC 7523, RS256). */
export function googleAssertion(settings: Pick<FcmSettings, "clientEmail">, key: KeyObject, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000);
  const claims = { iss: settings.clientEmail, scope: FCM_SCOPE, aud: GOOGLE_TOKEN_URL, iat, exp: iat + 3_600 };
  const input = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), key).toString("base64url")}`;
}

/** The `message` of a notification for one token. */
export function fcmMessage(token: string, content: PushContent, pushClickSecret: string, opts: { truncated?: boolean } = {}) {
  const p = pushPayload(content, pushClickSecret, opts);
  const tag = p.tag ?? p.kind.toLowerCase();
  return {
    token,
    data: { v: String(p.v), id: p.id, kind: p.kind, url: p.url, sig: p.sig, title: p.title, body: p.body, tag },
    android: {
      // TEST too: the member is looking at the phone.
      priority: TIME_SENSITIVE_KINDS.has(content.kind) || content.kind === "TEST" ? "HIGH" : "NORMAL",
      ttl: `${DISPATCH_RULES[content.kind].pushTtlSec || 60}s`,
      collapse_key: tag,
    },
  };
}

// Per process, not per sender (each job handler builds its own).
const accessTokens = new Map<string, { value: string; untilMs: number }>();

class FcmAuthError extends Error {}

export interface FcmSenderOptions {
  fcm: FcmSettings;
  pushClickSecret: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export class FcmSender implements PushSender {
  private readonly key: KeyObject;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly opts: FcmSenderOptions) {
    this.key = createPrivateKey(opts.fcm.privateKey);
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  async send(device: PushDevice, content: PushContent, opts: { truncated?: boolean } = {}): Promise<PushSendStatus> {
    const token = /^fcm:([A-Za-z0-9_:-]{32,1000})$/.exec(device.endpoint)?.[1];
    // Not a row the API writes: it can never be delivered to.
    if (!token) return { status: 410 };
    const message = fcmMessage(token, content, this.opts.pushClickSecret, opts);
    if (Buffer.byteLength(JSON.stringify(message.data), "utf8") > FCM_DATA_MAX_BYTES) return { status: 413 };
    const body = JSON.stringify({ message });
    try {
      const access = await this.accessToken();
      let res = await this.post(access, body);
      if (res.status === 401) res = await this.post(await this.accessToken(access), body);
      return outcomeOf(res.status, await res.json().catch(() => null));
    } catch (error) {
      if (error instanceof FcmAuthError) return { status: null, error: "fcm_auth", ours: true };
      return { status: null, error: `fcm_${error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unreachable"}`, ours: true };
    }
  }

  private post(access: string, body: string): Promise<Response> {
    return this.fetchImpl(`${FCM_ORIGIN}/v1/projects/${this.opts.fcm.projectId}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? PUSH_TIMEOUT_MS),
    });
  }

  /** The reused access token; a new one when it is about to end or is the `refused` one. */
  private async accessToken(refused?: string): Promise<string> {
    const cacheKey = this.opts.fcm.clientEmail;
    const at = this.now();
    const held = accessTokens.get(cacheKey);
    if (held && held.value !== refused && at < held.untilMs) return held.value;
    const res = await this.fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: googleAssertion(this.opts.fcm, this.key, at),
      }).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? PUSH_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (!res.ok || typeof data?.access_token !== "string") throw new FcmAuthError(`token endpoint answered ${res.status}`);
    const lifeMs = typeof data.expires_in === "number" ? data.expires_in * 1000 : 3_600_000;
    accessTokens.set(cacheKey, { value: data.access_token, untilMs: at + Math.max(0, lifeMs - TOKEN_MARGIN_MS) });
    return data.access_token;
  }
}

type FcmError = { error?: { status?: unknown; details?: { "@type"?: unknown; errorCode?: unknown; fieldViolations?: { field?: unknown }[] }[] } };

function outcomeOf(status: number, body: unknown): PushSendStatus {
  if (status >= 200 && status < 300) return { status };
  const error = (body as FcmError | null)?.error;
  const details = Array.isArray(error?.details) ? error.details : [];
  const code = details.map((d) => d.errorCode).find((c): c is string => typeof c === "string") ?? (typeof error?.status === "string" ? error.status : null);
  if (status === 404 || code === "UNREGISTERED") return { status: 410 };
  const field = details.flatMap((d) => (Array.isArray(d.fieldViolations) ? d.fieldViolations : [])).map((v) => v.field);
  if (status === 400 && code === "INVALID_ARGUMENT" && field.includes("message.token")) return { status: 410 };
  if (status === 413 || status === 429 || status >= 500) return { status };
  return { status: null, error: `fcm_${(code ?? String(status)).slice(0, 60)}`, ours: true };
}
