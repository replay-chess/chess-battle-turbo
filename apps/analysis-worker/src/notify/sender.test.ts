// The worker's push sender (docs/native R9): one sender per configured transport, the others left alone; null when no
// transport or no click secret is set, exactly as before for a worker with VAPID keys only.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";
import webpush from "web-push";
import { parseAccountSettings } from "../config/env";
import { CompositePushSender, pushSenderFor } from "./sender";
import type { PushContent, PushDevice, PushSender } from "./webpush";

const pem = (type: "ec" | "rsa") =>
  (type === "ec" ? generateKeyPairSync("ec", { namedCurve: "P-256" }) : generateKeyPairSync("rsa", { modulusLength: 2048 })).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const vapid = webpush.generateVAPIDKeys();
const SECRET = { PUSH_CLICK_SECRET: "c".repeat(40) };
const VAPID = { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: "mailto:hello@playchess.tech" };
const APNS = { APNS_KEY_ID: "ABCDE12345", APNS_TEAM_ID: "TEAM000001", APNS_PRIVATE_KEY: pem("ec") };
const FCM = { FCM_PROJECT_ID: "replay-chess-dev", FCM_CLIENT_EMAIL: "push@replay-chess-dev.iam.gserviceaccount.com", FCM_PRIVATE_KEY: pem("rsa") };

const device = (transport?: PushDevice["transport"]): PushDevice => ({ id: "1", endpoint: "x", ...(transport ? { transport } : {}), p256dh: null, auth: null, failures: 0 });
const content: PushContent = { ref: "cnotification00000000003", kind: "TEST", title: "t", body: "b", url: "/" };
const reach = (env: Record<string, string>) => {
  const s = pushSenderFor(parseAccountSettings(env, "test"), "test");
  return s && (["webpush", "apns", "fcm"] as const).filter((t) => s.supports!(device(t)));
};

describe("push sender", () => {
  it("reaches exactly the transports that have keys", () => {
    assert.equal(reach({}), null);
    assert.equal(reach({ ...VAPID, ...APNS, ...FCM }), null, "no click secret");
    assert.equal(reach(SECRET), null);
    assert.deepEqual(reach({ ...SECRET, ...VAPID }), ["webpush"]);
    assert.deepEqual(reach({ ...SECRET, ...APNS }), ["apns"]);
    assert.deepEqual(reach({ ...SECRET, ...VAPID, ...APNS, ...FCM }), ["webpush", "apns", "fcm"]);
  });

  it("picks the sender by the device; a row from before the column is a browser", async () => {
    const seen: string[] = [];
    const fake = (name: string): PushSender => ({ send: async () => (seen.push(name), { status: 201 }) });
    const s = new CompositePushSender({ webpush: fake("webpush"), apns: fake("apns") });
    await s.send(device(), content);
    await s.send(device("apns"), content);
    assert.deepEqual(seen, ["webpush", "apns"]);
    assert.equal(s.supports(device("fcm")), false);
    assert.deepEqual(await s.send(device("fcm"), content), { status: null, error: "transport_not_configured", ours: true });
  });
});
