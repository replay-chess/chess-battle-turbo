// The Notifications screen's pure helpers (phase-10 plan §4.10, §4.11, §5.2): the subscription request body, key
// decoding, the endpoint hash (same as the server's), platforms, reminder wording, the 30-day dismissals, the
// tournament-row adapter (interface check §2.2) and the device-list cache edits.
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { describe, it } from "node:test";
import { CHANNEL_KEYS } from "@repo/contracts/http/notifications.plain";
import { initialPromptState } from "./NotifPromptDialog";
import { keepTimeZone, markPushOffHere, NOTIF_DISMISS_MS, notifPromptAllowed, readNotifDismissals, showTimeZoneMismatch, snoozeNotifPrompt, DISMISSED_KEY } from "./dismissals";
import { grantedToastText, localHhMm, nextReminderLabel, reminderInstantLabel } from "./reminder";
import { endpointHashOf, platformOf, PushSetupError, subscribeDevice, subscriptionBody, urlBase64ToUint8Array } from "./subscribe";
import { HIDDEN_TOURNAMENT_CHANNELS, tournamentRowsVisible, visibleChannelKeys } from "./tournament-rows";
import { withDevice, withoutDevice } from "./usePushState";

class MemoryKV {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

describe("subscribe helpers", () => {
  it("concurrent subscribes share one attempt (the prompt's and the silent one), and the next call starts afresh", async () => {
    const a = subscribeDevice(null);
    const b = subscribeDevice(null);
    assert.equal(a, b);
    await assert.rejects(a, (e: unknown) => e instanceof PushSetupError);
    const c = subscribeDevice(null);
    assert.notEqual(c, a);
    await assert.rejects(c, (e: unknown) => e instanceof PushSetupError);
  });
  it("decodes an unpadded base64url VAPID key", () => {
    const bytes = new Uint8Array(65).map((_, i) => (i === 0 ? 4 : i));
    const b64url = Buffer.from(bytes).toString("base64url");
    assert.deepEqual(Array.from(urlBase64ToUint8Array(b64url)), Array.from(bytes));
  });
  it("hashes the endpoint like lib/notify/subscriptions.server.ts", async () => {
    const endpoint = "https://fcm.googleapis.com/fcm/send/abc:def";
    const server = createHash("sha256").update(endpoint, "utf8").digest("hex").slice(0, 16);
    assert.equal(await endpointHashOf(endpoint, webcrypto.subtle as unknown as SubtleCrypto), server);
  });
  it("builds ME-9b's body, capping the user agent and keeping oldEndpoint only when it differs", () => {
    const json = { endpoint: "https://push.example/a", keys: { p256dh: "BPk", auth: "au" } };
    assert.deepEqual(subscriptionBody(json, "desktop", "x".repeat(300)), { endpoint: json.endpoint, keys: json.keys, platform: "desktop", userAgent: "x".repeat(200) });
    assert.equal(subscriptionBody(json, "desktop", "", "https://push.example/a")?.oldEndpoint, undefined);
    assert.equal(subscriptionBody(json, "desktop", "", "https://push.example/old")?.oldEndpoint, "https://push.example/old");
    assert.equal(subscriptionBody({ endpoint: "https://push.example/a" }, "web", "ua"), null);
  });
  it("platforms", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)";
    assert.equal(platformOf(iphone, 5, true), "ios_pwa");
    assert.equal(platformOf(iphone, 5, false), "web");
    assert.equal(platformOf("Mozilla/5.0 (Linux; Android 14; Pixel 8)", 5, false), "android");
    assert.equal(platformOf("Mozilla/5.0 (X11; Linux x86_64)", 0, false), "desktop");
  });
});

describe("reminder wording", () => {
  const now = new Date("2026-12-02T12:00:00Z"); // 17:30 in Asia/Kolkata
  it("local times in the member's zone", () => assert.equal(localHhMm("Asia/Kolkata", now), "17:30"));
  it("today while still ahead, else tomorrow", () => {
    assert.equal(nextReminderLabel("19:00", "Asia/Kolkata", now), "today at 19:00");
    assert.equal(nextReminderLabel("13:00", "Asia/Kolkata", now), "tomorrow at 13:00");
  });
  it("the server's instant wins over the local guess", () => {
    assert.equal(reminderInstantLabel("2026-12-02T13:30:00Z", "Asia/Kolkata", now), "today at 19:00");
    assert.equal(reminderInstantLabel("2026-12-03T02:30:00Z", "Asia/Kolkata", now), "tomorrow at 08:00");
    assert.equal(reminderInstantLabel("2026-12-12T13:30:00Z", "Asia/Kolkata", now), "on 12 Dec at 19:00");
  });
  it("the granted toast (§4.11)", () => {
    assert.equal(grantedToastText({ remindersOn: true, reminderTime: "19:00", timeZone: "Asia/Kolkata", nextReminderAt: null, now }), "Reminders are on. Next one today at 19:00.");
    assert.equal(grantedToastText({ remindersOn: false, reminderTime: "19:00", timeZone: "Asia/Kolkata", nextReminderAt: null, now }), "Push is on for this browser.");
  });
});

describe("dismissals (rc:dismissed:v1)", () => {
  it("Not now snoozes the automatic prompt for 30 days and keeps P11's keys", () => {
    const kv = new MemoryKV();
    kv.setItem(DISMISSED_KEY, JSON.stringify({ pwaInstallSnoozeUntil: 5 }));
    snoozeNotifPrompt(kv, 1_000);
    assert.equal(notifPromptAllowed(kv, 1_000 + NOTIF_DISMISS_MS - 1), false);
    assert.equal(notifPromptAllowed(kv, 1_000 + NOTIF_DISMISS_MS), true);
    assert.equal(JSON.parse(kv.getItem(DISMISSED_KEY)!).pwaInstallSnoozeUntil, 5);
  });
  it("the time-zone banner: differs, not the UTC default, not kept for this pair", () => {
    const same = (a: string, b: string) => a === b;
    const kv = new MemoryKV();
    const show = (device: string | null, stored: string, now = 0) => showTimeZoneMismatch({ device, stored, dismissals: readNotifDismissals(kv), now, same });
    assert.equal(show("Europe/London", "Asia/Kolkata"), true);
    assert.equal(show("Asia/Kolkata", "Asia/Kolkata"), false);
    assert.equal(show("Europe/London", "UTC"), false);
    assert.equal(show(null, "Asia/Kolkata"), false);
    keepTimeZone(kv, "Europe/London", "Asia/Kolkata", 0);
    assert.equal(show("Europe/London", "Asia/Kolkata", 1), false);
    assert.equal(show("Europe/Paris", "Asia/Kolkata", 1), true);
    assert.equal(show("Europe/London", "Asia/Kolkata", NOTIF_DISMISS_MS), true);
  });
  it("Turn off on this device is remembered until the next subscribe, next to the other keys", () => {
    const kv = new MemoryKV();
    kv.setItem(DISMISSED_KEY, JSON.stringify({ pwaInstallSnoozeUntil: 5 }));
    markPushOffHere(kv, true);
    assert.equal(readNotifDismissals(kv).pushOffHere, true);
    markPushOffHere(kv, false);
    assert.equal(readNotifDismissals(kv).pushOffHere, undefined);
    assert.deepEqual(JSON.parse(kv.getItem(DISMISSED_KEY)!), { pwaInstallSnoozeUntil: 5 });
  });
  it("broken storage reads as nothing", () => {
    const kv = new MemoryKV();
    kv.setItem(DISMISSED_KEY, "{not json");
    assert.deepEqual(readNotifDismissals(kv), {});
    assert.equal(notifPromptAllowed(null, 0), true);
  });
});

describe("tournament rows (P12 tournaments-v3, D12-19)", () => {
  it("false while the key is not registered, whatever the payload says", () => {
    assert.equal(tournamentRowsVisible({ flags: { "tournaments-v3": true } }, "test", () => false), false);
  });
  it("P12 registered the key (lib/flags/registry/p12.ts): the real registry follows the viewer payload", () => {
    assert.equal(tournamentRowsVisible({ flags: { "tournaments-v3": true } }, "test"), true);
    assert.equal(tournamentRowsVisible({ flags: { "tournaments-v3": false } }, "test"), false);
  });
  it("follows the viewer payload once the key is registered", () => {
    const registered = () => true;
    assert.equal(tournamentRowsVisible({ flags: { "tournaments-v3": true } }, "test", registered), true);
    assert.equal(tournamentRowsVisible({ flags: { "tournaments-v3": false } }, "test", registered), false);
  });
  it("the channel rows without and with the tournament rows, in the board's order", () => {
    assert.deepEqual(visibleChannelKeys(false), ["challenge", "review_ready", "mistakes_due", "weekly_progress", "product_news"]);
    assert.deepEqual(visibleChannelKeys(true), CHANNEL_KEYS.filter((k) => k !== "tournament_new"));
  });
  it("flag on: `tournament_start` is shown in its board position; `tournament_new` stays hidden (D12-19 / O12-14)", () => {
    const on = visibleChannelKeys(true);
    assert.ok(on.includes("tournament_start"));
    assert.equal(on.includes("tournament_new"), false);
    assert.equal(visibleChannelKeys(false).includes("tournament_start"), false);
    assert.deepEqual(HIDDEN_TOURNAMENT_CHANNELS, ["tournament_new"]);
    // The board's order is kept: tournament_start sits where CHANNEL_KEYS puts it.
    assert.deepEqual(on, CHANNEL_KEYS.filter((k) => on.includes(k)));
  });
});

describe("prompt and device list", () => {
  it("the prompt's first state", () => {
    const base = { ios: false, standalone: false, pushManager: true, permission: "default" as NotificationPermission };
    assert.equal(initialPromptState(base), "ask");
    assert.equal(initialPromptState({ ...base, permission: "denied" }), "denied");
    assert.equal(initialPromptState({ ...base, ios: true }), "ios_install_first");
    assert.equal(initialPromptState({ ...base, ios: true, standalone: true }), "ask");
  });
  it("puts this device first, replacing its earlier row; removes by id", () => {
    const item = (id: string, endpointHash: string) => ({ id, platform: "desktop" as const, createdAt: "2026-12-01T00:00:00.000Z", lastSuccessAt: null, disabled: false, endpointHash });
    const list = { items: [item("a", "1111111111111111"), item("b", "2222222222222222")] };
    assert.deepEqual(withDevice(list, item("c", "2222222222222222")).items.map((i) => i.id), ["c", "a"]);
    assert.deepEqual(withoutDevice(list, "a").items.map((i) => i.id), ["b"]);
    assert.deepEqual(withDevice(undefined, item("c", "3")).items.map((i) => i.id), ["c"]);
  });
});
