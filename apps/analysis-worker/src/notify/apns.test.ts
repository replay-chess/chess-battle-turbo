// The APNs sender (docs/native R9; 10-play-tournaments-social.md §9.5) against a local HTTP/2 server: the request Apple
// would get (path, headers, body, a verifiable ES256 provider token that is reused), and what each answer means for the
// device. No request leaves the machine.
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { createServer, type Http2Server, type IncomingHttpHeaders } from "node:http2";
import { after, before, beforeEach, describe, it } from "node:test";
import { verifyPushClick } from "@repo/domain/notify/tokens";
import { ApnsSender, APNS_TOKEN_REUSE_MS, apnsBody } from "./apns";
import { PUSH_TRUNCATED_BODY_CHARS, type PushContent, type PushDevice } from "./webpush";

const CLICK = "c".repeat(40);
const TOKEN = "ab".repeat(32);
const content: PushContent = { ref: "cnotification00000000001", kind: "MISTAKES_DUE", title: "ReplayChess", body: "6 mistakes are due. About 4 minutes.", url: "/train" };
const device = (over: Partial<PushDevice> = {}): PushDevice => ({
  id: "1", endpoint: `apns:sandbox:${TOKEN}`, transport: "apns", p256dh: null, auth: null, apnsEnv: "sandbox", appId: "tech.playchess.app", failures: 0, ...over,
});

let keySeq = 0;
/** A fresh key id per sender: the provider token is held per process and key. */
function credentials() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const keyId = `KEY${String(++keySeq).padStart(7, "0")}`;
  return { apns: { keyId, teamId: "TEAM000001", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString() }, publicKey: publicKey.export({ type: "spki", format: "pem" }).toString() };
}

type Got = { headers: IncomingHttpHeaders; body: Record<string, unknown> };

describe("APNs sender", () => {
  let server: Http2Server;
  let origin = "";
  let got: Got[] = [];
  let answers: { status: number; reason?: string }[] = [];
  let connections = 0;

  before(async () => {
    server = createServer();
    server.on("session", () => void connections++);
    server.on("stream", (stream, headers) => {
      let text = "";
      stream.setEncoding("utf8");
      stream.on("data", (c: string) => (text += c));
      stream.on("end", () => {
        got.push({ headers, body: JSON.parse(text) as Record<string, unknown> });
        const a = answers.shift() ?? { status: 200 };
        stream.respond({ ":status": a.status });
        stream.end(a.reason ? JSON.stringify({ reason: a.reason }) : "");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(() => {
    got = [];
    answers = [];
    connections = 0;
  });

  const senderWith = (c: ReturnType<typeof credentials>, now?: () => number) =>
    new ApnsSender({ apns: c.apns, pushClickSecret: CLICK, origins: { sandbox: origin, production: origin }, timeoutMs: 1_000, ...(now ? { now } : {}) });

  it("the request: path, headers, alert, the signed click, and a provider token Apple can verify; one connection", async () => {
    const c = credentials();
    const nowMs = Date.UTC(2026, 11, 24, 10, 0, 0);
    const s = senderWith(c, () => nowMs);
    try {
      assert.deepEqual(await s.send(device(), content), { status: 200 });
      assert.deepEqual(await s.send(device(), { ...content, kind: "CHALLENGE", url: "https://evil.example/x" }), { status: 200 });
      const [first, second] = got;
      assert.equal(first!.headers[":method"], "POST");
      assert.equal(first!.headers[":path"], `/3/device/${TOKEN}`);
      assert.equal(first!.headers["apns-topic"], "tech.playchess.app");
      assert.equal(first!.headers["apns-push-type"], "alert");
      assert.equal(first!.headers["apns-priority"], "10");
      assert.equal(first!.headers["apns-collapse-id"], "mistakes_due");
      assert.equal(first!.headers["apns-expiration"], String(nowMs / 1000 + 4 * 3600));
      assert.deepEqual(first!.body.aps, { alert: { title: content.title, body: content.body }, sound: "default", "thread-id": "MISTAKES_DUE", "interruption-level": "active" });
      const rc = first!.body.rc as Record<string, string>;
      assert.deepEqual({ ...rc, sig: null }, { v: 1, id: content.ref, kind: "MISTAKES_DUE", url: "/train", sig: null });
      assert.ok(verifyPushClick(content.ref, rc.sig!, CLICK));
      assert.equal((second!.body.aps as Record<string, string>)["interruption-level"], "time-sensitive");
      assert.equal((second!.body.rc as Record<string, string>).url, "/", "never another site's URL");

      const jwt = /^bearer (.+)$/.exec(String(first!.headers.authorization))![1]!;
      const [h, p, sig] = jwt.split(".") as [string, string, string];
      assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), { alg: "ES256", kid: c.apns.keyId, typ: "JWT" });
      assert.deepEqual(JSON.parse(Buffer.from(p, "base64url").toString()), { iss: "TEAM000001", iat: nowMs / 1000 });
      assert.ok(verify("sha256", Buffer.from(`${h}.${p}`), { key: createPublicKey(c.publicKey), dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
      assert.equal(second!.headers.authorization, first!.headers.authorization, "the token is reused");
      assert.equal(connections, 1);
    } finally {
      s.close();
    }
  });

  it("the provider token is replaced after 45 minutes, and shared by the senders of one process", async () => {
    const c = credentials();
    let nowMs = Date.UTC(2026, 11, 24, 10, 0, 0);
    const a = senderWith(c, () => nowMs);
    const b = senderWith(c, () => nowMs);
    try {
      await a.send(device(), content);
      await b.send(device(), content);
      nowMs += APNS_TOKEN_REUSE_MS;
      await a.send(device(), content);
      const auth = got.map((g) => g.headers.authorization);
      assert.equal(auth[1], auth[0]);
      assert.notEqual(auth[2], auth[0]);
    } finally {
      a.close();
      b.close();
    }
  });

  it("answers: a dead token is 410; 413, 429 and 5xx pass; every other refusal is ours", async () => {
    const s = senderWith(credentials());
    try {
      const cases: [{ status: number; reason?: string }, unknown][] = [
        [{ status: 410, reason: "Unregistered" }, { status: 410 }],
        [{ status: 400, reason: "BadDeviceToken" }, { status: 410 }],
        [{ status: 400, reason: "DeviceTokenNotForTopic" }, { status: 410 }],
        [{ status: 413, reason: "PayloadTooLarge" }, { status: 413 }],
        [{ status: 429, reason: "TooManyRequests" }, { status: 429 }],
        [{ status: 503, reason: "Shutdown" }, { status: 503 }],
        [{ status: 429, reason: "TooManyProviderTokenUpdates" }, { status: null, error: "apns_TooManyProviderTokenUpdates", ours: true }],
        [{ status: 400, reason: "BadTopic" }, { status: null, error: "apns_BadTopic", ours: true }],
        [{ status: 403, reason: "InvalidProviderToken" }, { status: null, error: "apns_InvalidProviderToken", ours: true }],
      ];
      for (const [answer, want] of cases) {
        answers = [answer];
        assert.deepEqual(await s.send(device(), content), want, answer.reason);
      }
    } finally {
      s.close();
    }
  });

  it("an expired provider token is replaced and the push sent once more, only once", async () => {
    const c = credentials();
    let nowMs = Date.UTC(2026, 11, 24, 10, 0, 0);
    const s = senderWith(c, () => (nowMs += 1_000));
    try {
      answers = [{ status: 403, reason: "ExpiredProviderToken" }, { status: 200 }];
      assert.deepEqual(await s.send(device(), content), { status: 200 });
      assert.equal(got.length, 2);
      assert.notEqual(got[1]!.headers.authorization, got[0]!.headers.authorization);
      answers = [{ status: 403, reason: "ExpiredProviderToken" }, { status: 403, reason: "ExpiredProviderToken" }];
      assert.deepEqual(await s.send(device(), content), { status: null, error: "apns_ExpiredProviderToken", ours: true });
      assert.equal(got.length, 4);
    } finally {
      s.close();
    }
  });

  it("no connection and no answer are ours; a row the API cannot have written is dead without a request", async () => {
    const c = credentials();
    const off = new ApnsSender({ apns: c.apns, pushClickSecret: CLICK, origins: { sandbox: "http://127.0.0.1:1", production: "http://127.0.0.1:1" }, timeoutMs: 1_000 });
    assert.deepEqual(await off.send(device(), content), { status: null, error: "apns_unreachable", ours: true });
    off.close();

    const silent = createServer();
    silent.on("stream", () => undefined);
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", () => r()));
    const at = `http://127.0.0.1:${(silent.address() as { port: number }).port}`;
    const slow = new ApnsSender({ apns: c.apns, pushClickSecret: CLICK, origins: { sandbox: at, production: at }, timeoutMs: 50 });
    assert.deepEqual(await slow.send(device(), content), { status: null, error: "apns_timeout", ours: true });
    slow.close();
    await new Promise<void>((r) => silent.close(() => r()));

    const s = senderWith(c);
    for (const bad of [device({ endpoint: "https://push.example/x" }), device({ endpoint: "apns:sandbox:../../x" }), device({ appId: null }), device({ apnsEnv: null })]) {
      assert.deepEqual(await s.send(bad, content), { status: 410 });
    }
    assert.equal(got.length, 0);
    s.close();
  });

  it("a truncated body for the retry after a 413", () => {
    const { json } = apnsBody({ ...content, body: "x".repeat(300) }, CLICK, { truncated: true });
    assert.equal((JSON.parse(json) as { aps: { alert: { body: string } } }).aps.alert.body.length, PUSH_TRUNCATED_BODY_CHARS);
  });
});
