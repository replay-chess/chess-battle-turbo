// The FCM v1 sender (docs/native R9; 10-play-tournaments-social.md §9.5) with a fake fetch: the service-account exchange
// (a verifiable RS256 assertion, the access token reused under an hour), the data-only message, and what each answer
// means for the device.
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { describe, it } from "node:test";
import { verifyPushClick } from "@repo/domain/notify/tokens";
import { FCM_SCOPE, FcmSender, GOOGLE_TOKEN_URL } from "./fcm";
import type { PushContent, PushDevice } from "./webpush";

const CLICK = "c".repeat(40);
const TOKEN = `${"d".repeat(22)}:APA91b${"X-_9".repeat(30)}`;
const content: PushContent = { ref: "cnotification00000000002", kind: "CHALLENGE", title: "Ava challenged you", body: "10+0, rated.", url: "/play/friend/abc" };
const device = (over: Partial<PushDevice> = {}): PushDevice => ({
  id: "2", endpoint: `fcm:${TOKEN}`, transport: "fcm", p256dh: null, auth: null, appId: "tech.playchess.app", failures: 0, ...over,
});
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const PUB = publicKey.export({ type: "spki", format: "pem" }).toString();

let seq = 0;
function harness(answers: { status: number; body?: unknown }[] = [], token: { status: number; body?: unknown } | null = null) {
  const calls: { url: string; init: RequestInit }[] = [];
  let issued = 0;
  let nowMs = Date.UTC(2026, 11, 24, 10, 0, 0);
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    if (String(url) === GOOGLE_TOKEN_URL) {
      const t = token ?? { status: 200, body: { access_token: `access-${++issued}`, expires_in: 3_600, token_type: "Bearer" } };
      return new Response(JSON.stringify(t.body ?? {}), { status: t.status });
    }
    const a = answers.shift() ?? { status: 200, body: { name: "projects/replay-chess-dev/messages/1" } };
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  }) as typeof fetch;
  const fcm = { projectId: "replay-chess-dev", clientEmail: `push${++seq}@replay-chess-dev.iam.gserviceaccount.com`, privateKey: PEM };
  const sender = new FcmSender({ fcm, pushClickSecret: CLICK, fetchImpl, now: () => nowMs });
  return { sender, fcm, calls, sends: () => calls.filter((c) => c.url !== GOOGLE_TOKEN_URL), advance: (ms: number) => void (nowMs += ms), nowMs: () => nowMs };
}
const authOf = (c: { init: RequestInit }) => (c.init.headers as Record<string, string>).authorization;

describe("FCM sender", () => {
  it("exchanges the service account once and sends a data-only message", async () => {
    const h = harness();
    assert.deepEqual(await h.sender.send(device(), content), { status: 200 });
    assert.deepEqual(await h.sender.send(device(), { ...content, kind: "WEEKLY_PROGRESS" }), { status: 200 });
    assert.equal(h.calls.filter((c) => c.url === GOOGLE_TOKEN_URL).length, 1, "one access token");

    const form = new URLSearchParams(String(h.calls[0]!.init.body));
    assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [head, claims, sig] = form.get("assertion")!.split(".") as [string, string, string];
    assert.ok(verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), createPublicKey(PUB), Buffer.from(sig, "base64url")));
    const iat = h.nowMs() / 1000;
    assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), { iss: h.fcm.clientEmail, scope: FCM_SCOPE, aud: GOOGLE_TOKEN_URL, iat, exp: iat + 3_600 });

    const [first, second] = h.sends();
    assert.equal(first!.url, "https://fcm.googleapis.com/v1/projects/replay-chess-dev/messages:send");
    assert.equal(authOf(first!), "Bearer access-1");
    const { message } = JSON.parse(String(first!.init.body)) as { message: Record<string, unknown> & { data: Record<string, unknown> } };
    assert.deepEqual(Object.keys(message).sort(), ["android", "data", "token"], "no notification block");
    assert.equal(message.token, TOKEN);
    assert.deepEqual({ ...message.data, sig: null }, { v: "1", id: content.ref, kind: "CHALLENGE", url: "/play/friend/abc", sig: null, title: content.title, body: content.body, tag: "challenge" });
    assert.ok(Object.values(message.data).every((v) => typeof v === "string"));
    assert.ok(verifyPushClick(content.ref, String(message.data.sig), CLICK));
    assert.deepEqual(message.android, { priority: "HIGH", ttl: "3600s", collapse_key: "challenge" });
    const other = JSON.parse(String(second!.init.body)) as { message: { android: unknown } };
    assert.deepEqual(other.message.android, { priority: "NORMAL", ttl: "86400s", collapse_key: "weekly_progress" });
  });

  it("the access token is replaced before it ends, and after a 401 (one more try)", async () => {
    const h = harness();
    await h.sender.send(device(), content);
    h.advance(54 * 60_000);
    await h.sender.send(device(), content);
    h.advance(2 * 60_000);
    await h.sender.send(device(), content);
    assert.deepEqual(h.sends().map(authOf), ["Bearer access-1", "Bearer access-1", "Bearer access-2"]);

    const r = harness([{ status: 401 }, { status: 200 }]);
    assert.deepEqual(await r.sender.send(device(), content), { status: 200 });
    assert.deepEqual(r.sends().map(authOf), ["Bearer access-1", "Bearer access-2"]);
    const twice = harness([{ status: 401 }, { status: 401 }]);
    assert.deepEqual(await twice.sender.send(device(), content), { status: null, error: "fcm_401", ours: true });
  });

  it("answers: a dead token is 410; 429 and 5xx pass; every other refusal is ours", async () => {
    const fcmError = (errorCode: string) => ({ error: { status: "X", details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode }] } });
    const badRequest = (field: string) => ({
      error: { status: "INVALID_ARGUMENT", details: [{ "@type": "type.googleapis.com/google.rpc.BadRequest", fieldViolations: [{ field }] }] },
    });
    const cases: [{ status: number; body?: unknown }, unknown][] = [
      [{ status: 404, body: fcmError("UNREGISTERED") }, { status: 410 }],
      [{ status: 400, body: badRequest("message.token") }, { status: 410 }],
      [{ status: 400, body: badRequest("message.data") }, { status: null, error: "fcm_INVALID_ARGUMENT", ours: true }],
      [{ status: 403, body: fcmError("SENDER_ID_MISMATCH") }, { status: null, error: "fcm_SENDER_ID_MISMATCH", ours: true }],
      [{ status: 429, body: fcmError("QUOTA_EXCEEDED") }, { status: 429 }],
      [{ status: 503, body: fcmError("UNAVAILABLE") }, { status: 503 }],
    ];
    for (const [answer, want] of cases) assert.deepEqual(await harness([answer]).sender.send(device(), content), want);
  });

  it("a refused service account and a dead connection are ours; a foreign endpoint is dead without a request", async () => {
    const refused = harness([], { status: 400, body: { error: "invalid_grant" } });
    assert.deepEqual(await refused.sender.send(device(), content), { status: null, error: "fcm_auth", ours: true });
    assert.equal(refused.sends().length, 0);
    const fcm = { projectId: "replay-chess-dev", clientEmail: "down@replay-chess-dev.iam.gserviceaccount.com", privateKey: PEM };
    const down = new FcmSender({ fcm, pushClickSecret: CLICK, fetchImpl: (async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch });
    assert.deepEqual(await down.send(device(), content), { status: null, error: "fcm_unreachable", ours: true });
    const h = harness();
    for (const endpoint of ["https://fcm.googleapis.com/fcm/send/x", "fcm:short", `fcm:${"a".repeat(40)}/../x`]) {
      assert.deepEqual(await h.sender.send(device({ endpoint }), content), { status: 410 }, endpoint);
    }
    assert.equal(h.calls.length, 0);
  });
});
