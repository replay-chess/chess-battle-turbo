// Push to the iOS app: APNs over HTTP/2 with a provider token (docs/native R9; 10-play-tournaments-social.md §9.5).
//
//   POST /3/device/{token}  on api.push.apple.com or api.sandbox.push.apple.com, by the environment the token is from
//   authorization: bearer <ES256 JWT: kid = APNS_KEY_ID, iss = APNS_TEAM_ID, iat>  (reused; Apple refuses a new one more
//                  often than every 20 minutes and one older than an hour)
//
// The body carries what the browser payload carries (webpush.ts pushPayload): the alert, and `rc` with the notification's
// ref, kind, same-origin URL and signed click. What an answer means for the device:
//   410, 400 BadDeviceToken / DeviceTokenNotForTopic   the token is dead → 410 (the dispatcher deletes the row)
//   413, 429, 5xx                                      as the push services' (webpush.ts)
//   403 ExpiredProviderToken                           a new JWT and one more try
//   any other 4xx, no connection                       our own fault: `ours`, no failure is counted against the device
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { connect, constants, type ClientHttp2Session } from "node:http2";
import type { ApnsEnv, NotificationKindName } from "@repo/contracts/http/notifications.plain";
import { DISPATCH_RULES } from "@repo/domain/notify/dispatch-rules";
import type { AccountSettings } from "../config/env";
import { PUSH_TIMEOUT_MS, pushPayload, type PushContent, type PushDevice, type PushSender, type PushSendStatus } from "./webpush";

export const APNS_ORIGINS: Readonly<Record<ApnsEnv, string>> = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};
/** Apple's limit for an alert notification. */
export const APNS_PAYLOAD_MAX_BYTES = 4_096;
/** Within Apple's 20 to 60 minutes. */
export const APNS_TOKEN_REUSE_MS = 45 * 60_000;
/** A connection without a request for this long is closed (the next drain opens a new one). */
export const APNS_IDLE_MS = 60_000;

/** The kinds that may break through a Focus or the notification summary (something is waiting for the member now). */
export const TIME_SENSITIVE_KINDS: ReadonlySet<NotificationKindName> = new Set(["TOURNAMENT_STARTING", "CHALLENGE"]);

const DEAD_REASONS = new Set(["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered", "ExpiredToken"]);

type ApnsSettings = NonNullable<AccountSettings["apns"]>;

const b64url = (v: string | Buffer) => Buffer.from(v).toString("base64url");

/** The provider token (JWS ES256: the raw 64-byte signature, not DER). */
export function apnsJwt(settings: Pick<ApnsSettings, "keyId" | "teamId">, key: KeyObject, nowMs: number): string {
  const input = `${b64url(JSON.stringify({ alg: "ES256", kid: settings.keyId, typ: "JWT" }))}.${b64url(JSON.stringify({ iss: settings.teamId, iat: Math.floor(nowMs / 1000) }))}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

// Per process, not per sender: each job handler builds its own sender, and Apple counts new tokens per key.
const tokens = new Map<string, { jwt: string; madeAtMs: number }>();

export interface ApnsSenderOptions {
  apns: ApnsSettings;
  pushClickSecret: string;
  now?: () => number;
  timeoutMs?: number;
  /** Test seam: a local HTTP/2 server instead of Apple's hosts. */
  origins?: Readonly<Record<ApnsEnv, string>>;
}

/** The request body for a notification. */
export function apnsBody(content: PushContent, pushClickSecret: string, opts: { truncated?: boolean } = {}) {
  const p = pushPayload(content, pushClickSecret, opts);
  return {
    tag: p.tag ?? p.kind.toLowerCase(),
    json: JSON.stringify({
      aps: {
        alert: { title: p.title, body: p.body },
        sound: "default",
        "thread-id": p.kind,
        "interruption-level": TIME_SENSITIVE_KINDS.has(content.kind) ? "time-sensitive" : "active",
      },
      rc: { v: p.v, id: p.id, kind: p.kind, url: p.url, sig: p.sig },
    }),
  };
}

type ApnsAnswer = { status: number; reason: string | null };

export class ApnsSender implements PushSender {
  private readonly key: KeyObject;
  private readonly now: () => number;
  private readonly sessions = new Map<ApnsEnv, ClientHttp2Session>();

  constructor(private readonly opts: ApnsSenderOptions) {
    this.key = createPrivateKey(opts.apns.privateKey);
    this.now = opts.now ?? Date.now;
  }

  async send(device: PushDevice, content: PushContent, opts: { truncated?: boolean } = {}): Promise<PushSendStatus> {
    const env = device.apnsEnv;
    const token = /^apns:(?:sandbox|production):([0-9a-f]{64,200})$/.exec(device.endpoint)?.[1];
    // Not a row the API writes: it can never be delivered to.
    if (!token || !device.appId || (env !== "sandbox" && env !== "production")) return { status: 410 };
    const { json, tag } = apnsBody(content, this.opts.pushClickSecret, opts);
    if (Buffer.byteLength(json, "utf8") > APNS_PAYLOAD_MAX_BYTES) return { status: 413 };
    const ttl = DISPATCH_RULES[content.kind].pushTtlSec;
    const headers = {
      "apns-topic": device.appId,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": String(Math.floor(this.now() / 1000) + (ttl || 60)),
      "apns-collapse-id": tag,
      "content-type": "application/json",
    };
    try {
      const jwt = this.jwt();
      let answer = await this.request(env, token, { ...headers, authorization: `bearer ${jwt}` }, json);
      if (answer.status === 403 && answer.reason === "ExpiredProviderToken") {
        answer = await this.request(env, token, { ...headers, authorization: `bearer ${this.jwt(jwt)}` }, json);
      }
      return outcomeOf(answer);
    } catch (error) {
      return { status: null, error: `apns_${error instanceof Error && error.message === "timeout" ? "timeout" : "unreachable"}`, ours: true };
    }
  }

  /** The reused provider token; a new one when it is too old or is the `refused` one. */
  private jwt(refused?: string): string {
    const cacheKey = `${this.opts.apns.teamId}:${this.opts.apns.keyId}`;
    const at = this.now();
    const held = tokens.get(cacheKey);
    if (held && held.jwt !== refused && at - held.madeAtMs < APNS_TOKEN_REUSE_MS && held.madeAtMs <= at) return held.jwt;
    const jwt = apnsJwt(this.opts.apns, this.key, at);
    tokens.set(cacheKey, { jwt, madeAtMs: at });
    return jwt;
  }

  private session(env: ApnsEnv): ClientHttp2Session {
    const open = this.sessions.get(env);
    if (open && !open.closed && !open.destroyed) return open;
    const session = connect((this.opts.origins ?? APNS_ORIGINS)[env]);
    const drop = () => {
      if (this.sessions.get(env) === session) this.sessions.delete(env);
    };
    // Every request of the session gets the error itself; without a listener it would be thrown at the process.
    session.on("error", drop);
    session.on("goaway", drop);
    session.on("close", drop);
    session.setTimeout(APNS_IDLE_MS, () => session.close());
    session.unref();
    this.sessions.set(env, session);
    return session;
  }

  private request(env: ApnsEnv, token: string, headers: Record<string, string>, body: string): Promise<ApnsAnswer> {
    return new Promise((resolve, reject) => {
      const session = this.session(env);
      const stream = session.request({
        [constants.HTTP2_HEADER_METHOD]: "POST",
        [constants.HTTP2_HEADER_PATH]: `/3/device/${token}`,
        ...headers,
      });
      let status = 0;
      let text = "";
      const timer = setTimeout(() => {
        // A connection that stopped answering is not used again.
        session.destroy();
        reject(new Error("timeout"));
      }, this.opts.timeoutMs ?? PUSH_TIMEOUT_MS);
      stream.setEncoding("utf8");
      stream.on("response", (h) => {
        status = Number(h[constants.HTTP2_HEADER_STATUS] ?? 0);
      });
      stream.on("data", (chunk: string) => {
        if (text.length < 2_000) text += chunk;
      });
      stream.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      stream.on("close", () => {
        clearTimeout(timer);
        if (status === 0) reject(new Error("closed"));
        else resolve({ status, reason: reasonOf(text) });
      });
      stream.end(body);
    });
  }

  /** Closes the connections (tests; a worker lets them idle out). */
  close(): void {
    for (const s of this.sessions.values()) s.close();
    this.sessions.clear();
  }
}

function reasonOf(text: string): string | null {
  try {
    const reason = (JSON.parse(text) as { reason?: unknown }).reason;
    return typeof reason === "string" ? reason.slice(0, 60) : null;
  } catch {
    return null;
  }
}

function outcomeOf({ status, reason }: ApnsAnswer): PushSendStatus {
  if (status >= 200 && status < 300) return { status };
  if (status === 410 || (status === 400 && reason !== null && DEAD_REASONS.has(reason))) return { status: 410 };
  if (status === 429 && reason === "TooManyProviderTokenUpdates") return { status: null, error: "apns_TooManyProviderTokenUpdates", ours: true };
  if (status === 413 || status === 429 || status >= 500) return { status };
  return { status: null, error: `apns_${reason ?? status}`, ours: true };
}
