// Web Push sender (phase-10 plan §7.9, §8.11, §12.1 `payload.test`): endpoints (a known push service over https; the
// tests' reserved names and the loopback sink only outside production; never an IP literal or a redirect, verify-1 F1), the payload (contract shape, signed click, ≤ 3 KB, truncated body on a 413 retry, same-origin URL),
// and the request web-push builds (TTL per kind, topic, urgency, VAPID, aes128gcm) as a push service receives it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PushPayload } from "@repo/contracts/http/notifications";
import { verifyPushClick } from "@repo/domain/notify/tokens";
import webpush from "web-push";
import { endpointAllowed, pushPayload, PUSH_TRUNCATED_BODY_CHARS, WebPushSender } from "./webpush";
import { decryptPush } from "../testing/p10";
import { createECDH, randomBytes } from "node:crypto";

const CLICK = "c".repeat(40);
const content = { ref: "cnotification00000000001", kind: "MISTAKES_DUE" as const, title: "ReplayChess", body: "6 mistakes are due. About 4 minutes.", url: "/train" };

describe("web push", () => {
  it("allows the push services over https; reserved test names and loopback only in test/local; no internal host", () => {
    for (const ok of [
      "https://fcm.googleapis.com/fcm/send/x",
      "https://updates.push.services.mozilla.com/wpush/v2/x",
      "https://web.push.apple.com/QGx",
      "https://wns2-par02p.notify.windows.com/w/?token=x",
    ]) {
      assert.ok(endpointAllowed(ok, "production"), ok);
    }
    assert.ok(endpointAllowed("http://127.0.0.1:5020/push/x", "test"));
    assert.ok(endpointAllowed("http://localhost:4000/api/dev/push-sink/x", "local"));
    assert.ok(!endpointAllowed("http://localhost:4000/api/dev/push-sink/x", "dev"), "the deployed dev worker: push services only");
    assert.ok(!endpointAllowed("https://127.0.0.1:4003/internal/x", "dev"));
    assert.ok(endpointAllowed("https://push.example/send/abc", "test"));
    assert.ok(endpointAllowed("https://push.example.test/x", "local"));
    for (const bad of [
      "http://localhost:4000/x",
      "https://push.example.test/x",
      "https://169.254.169.254/opc/v1/instance/",
      "https://10.0.0.5:8443/",
      "https://127.0.0.1:4003/internal/x",
      "https://fcm.googleapis.com:8443/fcm/send/x",
      "https://user:pw@fcm.googleapis.com/fcm/send/x",
      "https://fcm.googleapis.com.evil.example.com/x",
      "https://evilfcm.googleapis.com.attacker.net/x",
      "http://fcm.googleapis.com/fcm/send/x",
    ]) {
      assert.ok(!endpointAllowed(bad, "production"), bad);
    }
    assert.ok(!endpointAllowed("https://169.254.169.254/opc/v1/instance/", "dev"));
    assert.ok(!endpointAllowed("https://10.0.0.5:8443/", "test"));
    assert.ok(!endpointAllowed("https://attacker.example.com/redirect", "dev"));
    assert.ok(!endpointAllowed("http://push.example/x", "test"));
    assert.ok(!endpointAllowed("not a url", "test"));
  });

  it("never follows a redirect: a 3xx is a dead endpoint (410) and the Location is never requested", async () => {
    const { createServer } = await import("node:http");
    const hits: string[] = [];
    const target = createServer((req, res) => {
      hits.push(`target ${req.url}`);
      res.writeHead(201).end();
    });
    await new Promise<void>((r) => target.listen(0, "127.0.0.1", () => r()));
    const tPort = (target.address() as { port: number }).port;
    const redirector = createServer((req, res) => {
      hits.push(`push ${req.url}`);
      res.writeHead(307, { location: `http://127.0.0.1:${tPort}/opc/v1/instance/` }).end();
    });
    await new Promise<void>((r) => redirector.listen(0, "127.0.0.1", () => r()));
    const rPort = (redirector.address() as { port: number }).port;
    try {
      const vapid = webpush.generateVAPIDKeys();
      const ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
      const sender = new WebPushSender({ vapid: { ...vapid, subject: "mailto:hello@playchess.tech" }, pushClickSecret: CLICK, appEnv: "test" });
      const device = { id: "1", endpoint: `http://127.0.0.1:${rPort}/push`, p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url"), failures: 0 };
      assert.deepEqual(await sender.send(device, content), { status: 410 });
      assert.deepEqual(hits, ["push /push"]);
    } finally {
      redirector.close();
      target.close();
    }
  });

  it("the payload is the contract's, signed, same-origin, and the truncated form shortens the body", () => {
    const p = PushPayload.parse(pushPayload(content, CLICK));
    assert.ok(verifyPushClick(p.id, p.sig, CLICK));
    assert.equal(p.tag, "mistakes_due");
    assert.equal(pushPayload({ ...content, url: "https://evil.example/x" }, CLICK).url, "/");
    assert.equal(pushPayload({ ...content, url: "//evil.example" }, CLICK).url, "/");
    const long = pushPayload({ ...content, body: "x".repeat(400) }, CLICK, { truncated: true });
    assert.equal(long.body.length, PUSH_TRUNCATED_BODY_CHARS);
  });

  it("sends an encrypted, VAPID-signed request a device can decrypt; TTL by kind; dead endpoints answer 410", async () => {
    const vapid = webpush.generateVAPIDKeys();
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const auth = randomBytes(16);
    let seen: { url: string; headers: Record<string, string>; body: Buffer } | null = null;
    const sender = new WebPushSender({
      vapid: { ...vapid, subject: "mailto:hello@playchess.tech" },
      pushClickSecret: CLICK,
      appEnv: "test",
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen = { url, headers: init.headers as Record<string, string>, body: Buffer.from(init.body as Uint8Array) };
        return new Response(null, { status: 201 });
      }) as unknown as typeof fetch,
    });
    const device = { id: "1", endpoint: "https://push.example/send/abc", p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url"), failures: 0 };
    assert.deepEqual(await sender.send(device, { ...content, kind: "TRIAL_ENDING" }), { status: 201 });
    assert.ok(seen);
    const s = seen as { url: string; headers: Record<string, string>; body: Buffer };
    assert.equal(s.headers.TTL, String(24 * 3600));
    assert.equal(s.headers.Topic, "TRIAL_ENDING");
    assert.equal(s.headers.Urgency, "normal");
    assert.match(s.headers.Authorization!, /^vapid t=.+, k=/);
    const plain = decryptPush(s.body, { privateKey: ecdh.getPrivateKey(), publicKey: ecdh.getPublicKey(), auth });
    assert.ok(plain);
    assert.equal(PushPayload.parse(JSON.parse(plain.toString("utf8"))).kind, "TRIAL_ENDING");
    assert.deepEqual(await sender.send({ ...device, endpoint: "http://push.example/x" }, content), { status: 410 });
    const bad = await sender.send({ ...device, p256dh: "short" }, content);
    assert.equal(bad.status, null);
  });
});
