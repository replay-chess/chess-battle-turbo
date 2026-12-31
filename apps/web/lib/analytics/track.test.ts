// fix-r28: `track()` before the consent bar is answered. Up to 50 events wait in memory; an accept sends them with
// the time they happened, a rejection forgets them, and nothing reaches PostHog, the e2e sink, a cookie or storage
// before the answer. A visitor who already declined is never buffered.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { PostHog } from "posthog-js";
import { changeConsent, type ApplyDeps } from "@/lib/consent/apply";
import { ACCEPT_ALL, NO_CONSENT, consentCookieOf } from "@/lib/consent/cookie";
import { resetConsentStoreForTests, setConsent } from "@/lib/consent/store";
import { capturePosthog, loadPosthog, resetPosthogClientForTests } from "./posthog-client";
import { PENDING_MAX, dropPendingEvents, flushPendingEvents, pendingEventCount, track } from "./track";

type Captured = { event: string; props: Record<string, unknown>; timestamp: Date | undefined };
const g = globalThis as { window?: unknown };
const cookieOf = (c: typeof ACCEPT_ALL, nowMs: number) => consentCookieOf(c, { nowMs, anonId: "AbCdEfGhIjKlMnOp" });

/** A stand-in PostHog that records captures; loaded at once. */
async function loadFake(): Promise<Captured[]> {
  const captured: Captured[] = [];
  const fake = {
    capture: (event: string, props: Record<string, unknown>, options?: { timestamp?: Date }) => void captured.push({ event, props, timestamp: options?.timestamp }),
  } as unknown as PostHog;
  loadPosthog(() => undefined, async () => ({ default: fake }));
  await new Promise((r) => setTimeout(r, 10));
  return captured;
}

/** Storage and cookie writes of the page, to prove nothing is stored while waiting. */
/** The page's listeners: track() arms `pagehide` once per module, so every fake window shares them. */
const listeners = new Map<string, () => void>();

function fakeWindow() {
  const writes: string[] = [];
  return {
    writes,
    listeners,
    window: {
      location: { pathname: "/pricing", search: "" },
      addEventListener: (type: string, fn: () => void) => void listeners.set(type, fn),
      localStorage: { setItem: (k: string) => void writes.push(`local:${k}`) },
      sessionStorage: { setItem: (k: string) => void writes.push(`session:${k}`) },
    },
  };
}

describe("track() before consent (fix-r28)", () => {
  let page: ReturnType<typeof fakeWindow>;
  beforeEach(() => {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";
    page = fakeWindow();
    g.window = page.window;
    resetConsentStoreForTests({ gateOn: true });
    resetPosthogClientForTests();
    dropPendingEvents();
  });
  afterEach(() => {
    dropPendingEvents();
    resetPosthogClientForTests();
    resetConsentStoreForTests();
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    delete g.window;
  });

  it("accept: the held events are sent in order with the time they happened; later events go straight through", async () => {
    const before = Date.now();
    track("pricing_plan_toggled", { plan: "yearly" });
    track("auth_signup_viewed", { source: "pricing", plan: "yearly", form: "prebuilt" });
    assert.equal(pendingEventCount(), 2);
    assert.deepEqual(page.writes, [], "nothing is written to storage while waiting");

    setConsent(cookieOf(ACCEPT_ALL, Date.now()));
    const captured = await loadFake();
    assert.equal(captured.length, 0, "loading the client sends nothing by itself");
    assert.equal(flushPendingEvents(), 2);
    assert.deepEqual(captured.map((c) => [c.event, c.props]), [
      ["pricing_plan_toggled", { plan: "yearly" }],
      ["auth_signup_viewed", { source: "pricing", plan: "yearly", form: "prebuilt" }],
    ]);
    for (const c of captured) {
      assert.ok(c.timestamp instanceof Date, "the original timestamp rides with the event");
      assert.ok(c.timestamp.getTime() >= before && c.timestamp.getTime() <= Date.now());
    }
    assert.equal(pendingEventCount(), 0);
    assert.equal(flushPendingEvents(), 0, "a second flush sends nothing");

    track("pricing_plan_toggled", { plan: "monthly" });
    assert.equal(captured.length, 3);
    assert.equal(captured[2]!.timestamp, undefined, "an event after the answer is captured now");
    assert.equal(pendingEventCount(), 0);
  });

  it("decline: the held events are dropped and never sent; a declined visitor is not buffered again", async () => {
    track("pricing_plan_toggled", { plan: "yearly" });
    track("pricing_plan_toggled", { plan: "monthly" });
    assert.equal(pendingEventCount(), 2);
    setConsent(cookieOf(NO_CONSENT, Date.now()));
    dropPendingEvents();
    assert.equal(pendingEventCount(), 0);
    track("pricing_plan_toggled", { plan: "yearly" });
    assert.equal(pendingEventCount(), 0, "a stored rejection is an answer: nothing waits");
    const captured = await loadFake();
    assert.equal(flushPendingEvents(), 0);
    assert.equal(captured.length, 0);
    assert.deepEqual(page.writes, []);
  });

  it("a flush without analytics consent sends nothing and empties the buffer", async () => {
    track("pricing_plan_toggled", { plan: "yearly" });
    const captured = await loadFake();
    assert.equal(flushPendingEvents(), 0);
    assert.equal(pendingEventCount(), 0);
    assert.equal(captured.length, 0);
  });

  it("cap: at most 50 events wait, the first 50", async () => {
    for (let i = 0; i < PENDING_MAX + 25; i++) track("help_searched", { q_len: i, results: 0 });
    assert.equal(PENDING_MAX, 50);
    assert.equal(pendingEventCount(), 50);
    setConsent(cookieOf(ACCEPT_ALL, Date.now()));
    const captured = await loadFake();
    assert.equal(flushPendingEvents(), 50);
    assert.deepEqual(captured.map((c) => c.props.q_len), Array.from({ length: 50 }, (_, i) => i));
  });

  it("leaving the page drops what waits; /dev demos and demo calls are never held", () => {
    track("pricing_plan_toggled", { plan: "yearly" });
    assert.equal(pendingEventCount(), 1);
    page.listeners.get("pagehide")!();
    assert.equal(pendingEventCount(), 0);
    track("pricing_plan_toggled", { plan: "yearly" }, { demo: true });
    (page.window.location as { pathname: string }).pathname = "/dev/ui/p11/pricing";
    track("pricing_plan_toggled", { plan: "yearly" });
    assert.equal(pendingEventCount(), 0);
  });

  it("the consent bar off: nothing is ever held (events go straight to the client)", async () => {
    resetConsentStoreForTests({ gateOn: false });
    const captured = await loadFake();
    track("pricing_plan_toggled", { plan: "yearly" });
    assert.equal(pendingEventCount(), 0);
    assert.equal(captured.length, 1);
  });

  it("changeConsent: an accept flushes before consent_choice, a rejection drops", () => {
    const calls: string[] = [];
    const deps: ApplyDeps = {
      posthogKey: undefined,
      idle: () => undefined,
      loadPosthog: () => undefined,
      loadedPosthog: () => null,
      clearPosthogQueue: () => undefined,
      startReplay: () => undefined,
      stopReplay: () => undefined,
      trackChoice: () => void calls.push("consent_choice"),
      jar: () => null,
      storages: () => [],
      location: () => null,
      signedIn: () => false,
      flushPending: () => void calls.push("flush"),
      dropPending: () => void calls.push("drop"),
    };
    changeConsent(cookieOf(ACCEPT_ALL, 1), null, { method: "accept_all", source: "banner" }, deps);
    assert.deepEqual(calls, ["flush", "consent_choice"]);
    calls.length = 0;
    changeConsent(cookieOf(NO_CONSENT, 2), null, { method: "reject", source: "banner" }, deps);
    assert.deepEqual(calls, ["drop"]);
  });
});

// The per-area helpers (trackReview, trackGame, …) call capturePosthog directly; they are held the same way.
describe("capturePosthog before consent (fix-r28)", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";
    g.window = fakeWindow().window;
    resetConsentStoreForTests({ gateOn: true });
    resetPosthogClientForTests();
  });
  afterEach(() => {
    resetPosthogClientForTests();
    resetConsentStoreForTests();
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    delete g.window;
  });

  it("unanswered: held, then sent with its time on accept", async () => {
    capturePosthog("review_complete_viewed", { moments: 3, found: 2 });
    assert.equal(pendingEventCount(), 1);
    setConsent(cookieOf(ACCEPT_ALL, Date.now()));
    const captured = await loadFake();
    assert.equal(flushPendingEvents(), 1);
    assert.deepEqual([captured[0]!.event, captured[0]!.props], ["review_complete_viewed", { moments: 3, found: 2 }]);
    assert.ok(captured[0]!.timestamp instanceof Date);
  });

  it("declined, or no PostHog key: nothing is held", () => {
    setConsent(cookieOf(NO_CONSENT, Date.now()));
    capturePosthog("review_complete_viewed", { moments: 3, found: 2 });
    assert.equal(pendingEventCount(), 0);
    resetConsentStoreForTests({ gateOn: true });
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    capturePosthog("review_complete_viewed", { moments: 3, found: 2 });
    assert.equal(pendingEventCount(), 0);
  });
});
