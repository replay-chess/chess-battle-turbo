// Test harness for the P10 notification and milestone jobs (P10-WP3A integration tests). Never imported by app code.
//
//   setupP10Int(label)      testing/pg's private schema (its own `jobs`, …) plus a private `email_budget_days`, so the
//                           budget tests count only their own sends; `notifications` and `push_subscriptions` stay the
//                           public tables (the SECURITY DEFINER `notification_recipient_email(id)` reads the public one)
//   jobContext(env, …)      a RUNNING job row of this worker in the private `jobs` and the JobContext a handler gets
//   startPushSink()         the local push service: a loopback http server that answers each device's scripted status
//                           and decrypts what arrived with the device's own keys (RFC 8291), as a browser would
//   startEmitSink(ring)     the socket server's `/internal/emit` as far as the worker sees it: signature verified with
//                           the socket's key ring, body validated against EmitBody and the event's registry schema
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { kidMayEmit, verifyInternal, type KeyRing } from "@repo/contracts/internal/auth";
import type { JobPayload, RunJobKind } from "@repo/contracts/internal/jobs";
import { EmitBody } from "@repo/contracts/socket/internal";
import { USER_EVENTS } from "@repo/contracts/socket/user";
import type { Clock } from "../scheduler/clock";
import type { JobContext } from "../jobs/types";
import { silentLogger } from "../obs/log";
import { Metrics } from "../obs/metrics";
import { RecordingTelemetry } from "../obs/telemetry";
import type { Heartbeat } from "../queue/heartbeat";
import type { EmitSink } from "../socket/emit";
import { setupInt, type IntEnv } from "./pg";

export async function setupP10Int(label: string): Promise<IntEnv> {
  const env = await setupInt(label);
  await env.owner.query(`CREATE TABLE ${env.schema}.email_budget_days (LIKE public.email_budget_days INCLUDING ALL)`);
  const worker = new URL(process.env.TEST_WORKER_DATABASE_URL ?? process.env.TEST_DATABASE_URL!).username;
  if (worker !== new URL(process.env.TEST_DATABASE_URL!).username) {
    await env.owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${env.schema}.email_budget_days TO "${worker}"`);
  }
  return env;
}

export const ME = "int-p10wp3a-00000001";

/** A RUNNING job of `kind` held by ME (so the handler's lock guard passes) and its context. */
export async function jobContext<K extends RunJobKind>(
  env: IntEnv,
  kind: K,
  payload: JobPayload<K>,
  opts: { clock: Clock; emitter: EmitSink; appEnv?: "test" | "dev" | "production"; createdAgoSec?: number; dedupeKey?: string },
): Promise<{ ctx: JobContext<K>; jobId: string; telemetry: RecordingTelemetry }> {
  const { rows } = await env.owner.query<{ id: string; createdAtMs: number }>(
    `INSERT INTO ${env.schema}.jobs (kind, status, priority, "runAt", payload, "dedupeKey", attempts, "maxAttempts", "lockedBy",
                                     "lockedAt", "heartbeatAt", "startedAt", "createdAt")
     VALUES ($1::"JobKind", 'RUNNING', 30, (now() AT TIME ZONE 'UTC'), $2::jsonb, $3, 1, 3, $4,
             (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'),
             (now() AT TIME ZONE 'UTC') - ($5::int * interval '1 second'))
     RETURNING id::text AS id, (extract(epoch FROM "createdAt") * 1000)::float8 AS "createdAtMs"`,
    [kind, JSON.stringify(payload), opts.dedupeKey ?? `t:${kind}:${randomBytes(6).toString("hex")}`, ME, opts.createdAgoSec ?? 0],
  );
  const jobId = rows[0]!.id;
  const telemetry = new RecordingTelemetry();
  const nowMs = opts.clock.now();
  const ctx: JobContext<K> = {
    job: {
      id: jobId,
      kind,
      payload,
      attempts: 1,
      maxAttempts: 3,
      priority: 30,
      gameId: null,
      userId: null,
      runAtMs: nowMs,
      createdAtMs: Number(rows[0]!.createdAtMs),
      claimedAtMs: nowMs,
    },
    payload,
    me: ME,
    appEnv: opts.appEnv ?? "test",
    db: env.db,
    clock: opts.clock,
    log: silentLogger,
    metrics: new Metrics({ workerId: "int-p10wp3a", bootId: "00000001", version: "0", profile: "sf18-v1" }, nowMs),
    telemetry,
    emitter: opts.emitter,
    engine: null,
    evalCache: null,
    evalCacheMaxBytes: 0,
    lag: null,
    heartbeat: { noteWrite: () => undefined } as unknown as Heartbeat,
    signal: new AbortController().signal,
    isWatched: () => false,
    takeFault: () => null,
  };
  return { ctx, jobId, telemetry };
}

/** The job row's status and result (the private `jobs`). */
export async function jobOutcome(env: IntEnv, id: string): Promise<{ status: string; result: Record<string, unknown> | null }> {
  const { rows } = await env.owner.query<{ status: string; result: Record<string, unknown> | null }>(
    `SELECT status::text AS status, result FROM ${env.schema}.jobs WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

// ── the local push service ───────────────────────────────────────────────────────────────────────────────────────
export interface SinkDevice {
  token: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface SinkMessage {
  token: string;
  status: number;
  headers: Record<string, string | undefined>;
  payload: Record<string, unknown> | null;
  bytes: number;
}

/** RFC 8291 aes128gcm decryption with the user agent's private key and auth secret (null on any failure). */
export function decryptPush(body: Buffer, keys: { privateKey: Buffer; publicKey: Buffer; auth: Buffer }): Buffer | null {
  try {
    const salt = body.subarray(0, 16);
    const idlen = body.readUInt8(20);
    const senderPublic = body.subarray(21, 21 + idlen);
    const cipher = body.subarray(21 + idlen);
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(keys.privateKey);
    const secret = ecdh.computeSecret(senderPublic);
    const ikm = Buffer.from(hkdfSync("sha256", secret, keys.auth, Buffer.concat([Buffer.from("WebPush: info\0"), keys.publicKey, senderPublic]), 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(cipher.subarray(cipher.length - 16));
    const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
    let end = plain.length - 1;
    while (end >= 0 && plain[end] === 0) end--;
    return plain[end] === 2 ? plain.subarray(0, end) : null;
  } catch {
    return null;
  }
}

export interface PushSink {
  base: string;
  /** A device: what a browser's PushManager would hand to ME-9b. */
  device(): SinkDevice;
  /** The status the next requests to this device get (default 201). */
  answer(token: string, ...statuses: number[]): void;
  received(token?: string): SinkMessage[];
  close(): Promise<void>;
}

export async function startPushSink(): Promise<PushSink> {
  const keys = new Map<string, { privateKey: Buffer; publicKey: Buffer; auth: Buffer }>();
  const scripted = new Map<string, number[]>();
  const messages: SinkMessage[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const token = (req.url ?? "").split("/").pop() ?? "";
      const k = keys.get(token);
      const queue = scripted.get(token);
      const status = !k ? 410 : queue && queue.length ? queue.shift()! : 201;
      const body = Buffer.concat(chunks);
      const plain = k ? decryptPush(body, k) : null;
      messages.push({
        token,
        status,
        headers: {
          ttl: req.headers.ttl as string | undefined,
          urgency: req.headers.urgency as string | undefined,
          topic: req.headers.topic as string | undefined,
          "content-encoding": req.headers["content-encoding"] as string | undefined,
          authorization: req.headers.authorization,
        },
        payload: plain ? (JSON.parse(plain.toString("utf8")) as Record<string, unknown>) : null,
        bytes: body.length,
      });
      res.statusCode = status;
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    device() {
      const ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
      const token = randomBytes(12).toString("base64url");
      const auth = randomBytes(16);
      keys.set(token, { privateKey: ecdh.getPrivateKey(), publicKey: ecdh.getPublicKey(), auth });
      return { token, endpoint: `${base}/push/${token}`, p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") };
    },
    answer(token, ...statuses) {
      scripted.set(token, [...(scripted.get(token) ?? []), ...statuses]);
    },
    received(token) {
      return token ? messages.filter((m) => m.token === token) : [...messages];
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

// ── the socket server's /internal/emit ───────────────────────────────────────────────────────────────────────────
export interface EmittedFrame {
  kid: string;
  event: string;
  data: unknown;
  targets: string[];
  dedupeKey: string | null;
}

export async function startEmitSink(socketRing: KeyRing): Promise<{ base: string; frames: EmittedFrame[]; refused: string[]; close(): Promise<void> }> {
  const frames: EmittedFrame[] = [];
  const refused: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (req.url !== "/internal/emit") {
        // The worker's other socket call (`GET /internal/load`, the lag pause): an idle socket server.
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ loopLagP99Ms: 1, liveGames: 0, sockets: 0, draining: false }));
        return;
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const v = verifyInternal({ headers, method: req.method ?? "POST", path: req.url ?? "", body: raw, keys: socketRing, nowMs: Date.now() });
      const body = EmitBody.safeParse(JSON.parse(raw || "null"));
      // User-room events are validated against their registry schema; the analysis events pass on the kid's policy.
      const schema = body.success ? (USER_EVENTS as Record<string, { safeParse(v: unknown): { success: boolean } } | undefined>)[body.data.event] : undefined;
      if (!v.ok || !body.success || !kidMayEmit(v.kid, body.data.event) || (schema && !schema.safeParse(body.data.data).success)) {
        refused.push(!v.ok ? `auth:${v.reason}` : !body.success ? `body:${raw.slice(0, 160)}` : `event:${body.data.event}`);
        res.statusCode = v.ok ? 422 : 401;
        res.end();
        return;
      }
      frames.push({
        kid: v.kid,
        event: body.data.event,
        data: body.data.data,
        targets: body.data.targets.map((t) => ("userRef" in t ? t.userRef : t.room)),
        dedupeKey: body.data.dedupeKey ?? null,
      });
      res.statusCode = 202;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ delivered: 1 }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, frames, refused, close: () => new Promise<void>((r) => server.close(() => r())) };
}
