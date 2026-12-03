// worker/push.ts (phase-10 plan §7.6, §12.1 `worker/push.test.ts`): the push, notificationclick and
// pushsubscriptionchange listeners driven through a fake ServiceWorkerGlobalScope (events dispatched to the listeners
// registerPushHandlers installed, `waitUntil` promises awaited).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FALLBACK_BODY, PUSH_BADGE, PUSH_ICON, parsePushData, registerPushHandlers, safePath, workerPlatform, type PushScopeLike, type PushSubscriptionLike, type PushWindowClient } from "./push";

const ORIGIN = "https://app.example";

type Listener = (e: never) => void;

class FakeScope {
  location = { origin: ORIGIN };
  navigator = { userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/131" };
  shown: { title: string; options: NotificationOptions & { renotify?: boolean } }[] = [];
  fetches: { url: string; init: RequestInit | undefined }[] = [];
  opened: string[] = [];
  windows: (PushWindowClient & { focused: boolean; navigatedTo: string | null })[] = [];
  subscribeCalls: { userVisibleOnly: boolean; applicationServerKey?: ArrayBuffer | null }[] = [];
  nextSubscription: PushSubscriptionLike | null = null;
  fetchStatus = 201;
  listeners = new Map<string, Listener[]>();

  registration = {
    showNotification: async (title: string, options: NotificationOptions & { renotify?: boolean }) => {
      this.shown.push({ title, options });
    },
    pushManager: {
      subscribe: async (options: { userVisibleOnly: boolean; applicationServerKey?: ArrayBuffer | null }) => {
        this.subscribeCalls.push(options);
        if (!this.nextSubscription) throw new Error("no subscription");
        return this.nextSubscription;
      },
    },
  };
  clients = {
    matchAll: async () => this.windows,
    openWindow: async (url: string) => {
      this.opened.push(url);
      return null;
    },
  };
  fetch = async (url: string, init?: RequestInit) => {
    this.fetches.push({ url, init });
    return new Response(null, { status: this.fetchStatus });
  };
  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  async dispatch(type: string, event: Record<string, unknown>): Promise<void> {
    const waits: Promise<unknown>[] = [];
    for (const l of this.listeners.get(type) ?? []) l({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) } as never);
    await Promise.all(waits);
  }
  window(url: string) {
    const w = {
      url,
      focused: false,
      navigatedTo: null as string | null,
      focus: async () => {
        w.focused = true;
      },
      navigate: async (to: string) => {
        w.navigatedTo = to;
      },
    };
    this.windows.push(w);
    return w;
  }
}

function scope(): FakeScope {
  const s = new FakeScope();
  registerPushHandlers(s as unknown as PushScopeLike);
  return s;
}

const payload = (over: Record<string, unknown> = {}) => ({
  json: () => ({ v: 1, id: "ntf_abc123", kind: "MISTAKES_DUE", title: "ReplayChess", body: "6 mistakes are due. About 4 minutes.", url: "/train", sig: "s1g_abcdefghijklmnop", tag: "mistakes", ...over }),
});

const sub = (endpoint: string, key: ArrayBuffer | null = null): PushSubscriptionLike => ({
  endpoint,
  options: { applicationServerKey: key },
  toJSON: () => ({ endpoint, keys: { p256dh: "BPk3y", auth: "au7h" } }),
});

describe("push", () => {
  it("shows the payload's notification with its tag, icons and the click data", async () => {
    const s = scope();
    await s.dispatch("push", { data: payload() });
    assert.equal(s.shown.length, 1);
    const { title, options } = s.shown[0]!;
    assert.equal(title, "ReplayChess");
    assert.equal(options.body, "6 mistakes are due. About 4 minutes.");
    assert.equal(options.tag, "mistakes");
    assert.equal(options.renotify, false);
    assert.equal(options.icon, PUSH_ICON);
    assert.equal(options.badge, PUSH_BADGE);
    assert.deepEqual(options.data, { url: "/train", id: "ntf_abc123", sig: "s1g_abcdefghijklmnop", kind: "MISTAKES_DUE" });
  });

  it("a TEST renotifies and is tagged by its kind when the payload has no tag", async () => {
    const s = scope();
    await s.dispatch("push", { data: payload({ kind: "TEST", tag: undefined }) });
    assert.equal(s.shown[0]!.options.tag, "TEST");
    assert.equal(s.shown[0]!.options.renotify, true);
  });

  it("an unreadable or foreign payload still shows the fallback notification pointing home", async () => {
    const s = scope();
    await s.dispatch("push", { data: null });
    await s.dispatch("push", { data: { json: () => { throw new SyntaxError("not json"); } } });
    await s.dispatch("push", { data: payload({ url: "https://evil.example/x" }) });
    await s.dispatch("push", { data: payload({ v: 2 }) });
    assert.equal(s.shown.length, 4);
    for (const n of s.shown) {
      assert.equal(n.options.body, FALLBACK_BODY);
      assert.deepEqual(n.options.data, { url: "/" });
    }
  });

  it("parsePushData keeps only same-origin paths and caps the text", () => {
    assert.equal(parsePushData(payload({ url: "//evil.example" })), null);
    assert.equal(parsePushData(payload({ id: "bad id" })), null);
    assert.equal(parsePushData(payload({ title: "x".repeat(200) }))!.title.length, 80);
    assert.equal(safePath("/review/abc?x=1"), "/review/abc?x=1");
    assert.equal(safePath("/\\evil"), null);
    assert.equal(safePath("javascript:alert(1)"), null);
  });
});

describe("notificationclick", () => {
  const notification = (data: unknown) => {
    const n = { data, closed: false, close: () => (n.closed = true) };
    return n;
  };

  it("closes it, posts the signed beacon without cookies, focuses this origin's window and navigates it", async () => {
    const s = scope();
    const other = s.window("https://other.example/");
    const mine = s.window(`${ORIGIN}/home`);
    const n = notification({ url: "/train", id: "ntf_abc123", sig: "s1g_abcdefghijklmnop" });
    await s.dispatch("notificationclick", { notification: n });
    assert.equal(n.closed, true);
    assert.equal(s.fetches.length, 1);
    assert.equal(s.fetches[0]!.url, "/api/push/clicked");
    assert.equal(s.fetches[0]!.init?.method, "POST");
    assert.equal(s.fetches[0]!.init?.credentials, "omit");
    assert.equal(s.fetches[0]!.init?.keepalive, true);
    assert.deepEqual(JSON.parse(String(s.fetches[0]!.init?.body)), { id: "ntf_abc123", sig: "s1g_abcdefghijklmnop" });
    assert.equal(mine.focused, true);
    assert.equal(mine.navigatedTo, `${ORIGIN}/train`);
    assert.equal(other.focused, false);
    assert.deepEqual(s.opened, []);
  });

  it("opens a window when none of this origin is open; an unsigned notification sends no beacon", async () => {
    const s = scope();
    await s.dispatch("notificationclick", { notification: notification({ url: "/review/g1" }) });
    assert.deepEqual(s.opened, [`${ORIGIN}/review/g1`]);
    assert.equal(s.fetches.length, 0);
  });

  it("a foreign url in the data opens the app's home instead", async () => {
    const s = scope();
    await s.dispatch("notificationclick", { notification: notification({ url: "https://evil.example/", id: "ntf_abc123", sig: "s1g_abcdefghijklmnop" }) });
    assert.deepEqual(s.opened, [`${ORIGIN}/`]);
  });
});

describe("pushsubscriptionchange", () => {
  it("stores the handed-over subscription with the rotated endpoint as oldEndpoint, with the session cookie", async () => {
    const s = scope();
    await s.dispatch("pushsubscriptionchange", { oldSubscription: sub("https://push.example/old"), newSubscription: sub("https://push.example/new") });
    assert.equal(s.subscribeCalls.length, 0);
    assert.equal(s.fetches.length, 1);
    assert.equal(s.fetches[0]!.url, "/api/me/push-subscriptions");
    assert.equal(s.fetches[0]!.init?.credentials, "include");
    assert.deepEqual(JSON.parse(String(s.fetches[0]!.init?.body)), {
      endpoint: "https://push.example/new",
      keys: { p256dh: "BPk3y", auth: "au7h" },
      platform: "android",
      userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/131",
      oldEndpoint: "https://push.example/old",
    });
  });

  it("subscribes again with the old subscription's VAPID key when the browser handed none over", async () => {
    const s = scope();
    const key = new Uint8Array([4, 1, 2]).buffer;
    s.nextSubscription = sub("https://push.example/fresh");
    await s.dispatch("pushsubscriptionchange", { oldSubscription: sub("https://push.example/old", key), newSubscription: null });
    assert.equal(s.subscribeCalls.length, 1);
    assert.equal(s.subscribeCalls[0]!.userVisibleOnly, true);
    assert.equal(s.subscribeCalls[0]!.applicationServerKey, key);
    assert.equal(JSON.parse(String(s.fetches[0]!.init?.body)).endpoint, "https://push.example/fresh");
  });

  it("does nothing when no new subscription can be made", async () => {
    const s = scope();
    await s.dispatch("pushsubscriptionchange", { oldSubscription: sub("https://push.example/old") });
    assert.equal(s.fetches.length, 0);
  });

  it("workerPlatform reads the user agent", () => {
    assert.equal(workerPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"), "ios_pwa");
    assert.equal(workerPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "desktop");
    assert.equal(workerPlatform("Mozilla/5.0 (Linux; Android 14)"), "android");
    assert.equal(workerPlatform("Bot/1"), "web");
  });
});
