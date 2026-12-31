// The local push sink (test hook `dev-push-sink`, phase-10 plan §7.11 DEV-3; build plan rule 6: no real push). A spec
// registers a sink subscription for its signed-in member: the server makes a P-256 key pair and an auth secret like a
// browser would, and stores the subscription through the product's own upsert with the endpoint
// `<origin>/api/dev/push-sink/<token>`. The worker's real web-push request (VAPID JWT, aes128gcm) then lands on that
// endpoint, which keeps it in memory and decrypts it with the private key (RFC 8291 / RFC 8188), so a spec can read
// the exact payload a service worker would receive. Process memory (`globalThis`), dev/test servers only.
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";

export interface SinkMessage {
  at: string;
  headers: { ttl: string | null; urgency: string | null; topic: string | null; contentEncoding: string | null; authorization: "vapid" | "other" | null };
  /** The decrypted payload (JSON), or null when it could not be decrypted. */
  payload: unknown;
  bytes: number;
}

interface Sink {
  userId: string;
  privateKey: Buffer;
  publicKey: Buffer;
  auth: Buffer;
  received: SinkMessage[];
}

const STORE_KEY = "__rcPushSinks";
function store(): Map<string, Sink> {
  const g = globalThis as unknown as Record<string, Map<string, Sink> | undefined>;
  return (g[STORE_KEY] ??= new Map());
}

/** A new sink: its token and the subscription keys (base64url) the browser would have sent. */
export function createSink(userId: string): { token: string; p256dh: string; auth: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const token = randomBytes(18).toString("base64url");
  const auth = randomBytes(16);
  store().set(token, { userId, privateKey: ecdh.getPrivateKey(), publicKey: ecdh.getPublicKey(), auth, received: [] });
  return { token, p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") };
}

export function sinkOf(token: string): Sink | null {
  return store().get(token) ?? null;
}

/** RFC 8291 aes128gcm decryption with the user agent's keys; null on any failure. */
export function decryptAes128gcm(body: Buffer, keys: { privateKey: Buffer; publicKey: Buffer; auth: Buffer }): Buffer | null {
  try {
    const salt = body.subarray(0, 16);
    const idlen = body.readUInt8(20);
    const senderPublic = body.subarray(21, 21 + idlen);
    const cipher = body.subarray(21 + idlen);
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(keys.privateKey);
    const secret = ecdh.computeSecret(senderPublic);
    const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), keys.publicKey, senderPublic]);
    const ikm = Buffer.from(hkdfSync("sha256", secret, keys.auth, keyInfo, 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
    decipher.setAuthTag(cipher.subarray(cipher.length - 16));
    const plain = Buffer.concat([decipher.update(cipher.subarray(0, cipher.length - 16)), decipher.final()]);
    // Padding: the last record ends with 0x02 followed by zeros.
    let end = plain.length - 1;
    while (end >= 0 && plain[end] === 0) end--;
    return plain[end] === 2 ? plain.subarray(0, end) : null;
  } catch {
    return null;
  }
}

/** Records one push request (the worker's POST). False = no such sink. */
export function recordPush(token: string, headers: Headers, body: Buffer, now: Date): boolean {
  const sink = sinkOf(token);
  if (!sink) return false;
  const plain = decryptAes128gcm(body, sink);
  let payload: unknown = null;
  if (plain) {
    try {
      payload = JSON.parse(plain.toString("utf8"));
    } catch {
      payload = null;
    }
  }
  const authz = headers.get("authorization");
  sink.received.push({
    at: now.toISOString(),
    headers: {
      ttl: headers.get("ttl"),
      urgency: headers.get("urgency"),
      topic: headers.get("topic"),
      contentEncoding: headers.get("content-encoding"),
      authorization: authz === null ? null : authz.startsWith("vapid ") ? "vapid" : "other",
    },
    payload,
    bytes: body.length,
  });
  if (sink.received.length > 100) sink.received.shift();
  return true;
}
