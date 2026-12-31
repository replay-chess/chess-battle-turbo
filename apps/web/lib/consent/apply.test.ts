// lib/consent/apply.ts (phase-11 plan §8.5, §12.1 row `lib/consent/apply.test.ts`), with mocked loaders: analytics on →
// the PostHog loader runs once (idle at boot, at once after a choice); off → never; withdraw clears ph_* keys and stops
// the instance (opted out by default, opt_out_capturing, sends dropped; never reset); replay on → the lazy Replay loader once; GPC pre-selects off; consent_choice only when
// analytics becomes true; the first-touch cookie only with analytics.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, it } from "node:test";
import type { PostHog } from "posthog-js";
import { ACCEPT_ALL, NO_CONSENT, consentCookieOf, type ConsentChoice } from "./cookie";
import {
  FIRST_TOUCH_COOKIE,
  bootConsent,
  changeConsent,
  clearPosthogStorage,
  firstTouchValue,
  gpcEnabled,
  initPosthogWithConsent,
  isPosthogKey,
  posthogInitOptions,
  referrerHostOf,
  resetApplyForTests,
  type ApplyDeps,
} from "./apply";

/** A cookie jar that behaves like document.cookie (set one, read all; Max-Age=0 deletes; domains ignored). */
function jar(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    get cookie() {
      return [...store].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(line: string) {
      const [pair, ...attrs] = line.split(";").map((s) => s.trim());
      const eq = pair!.indexOf("=");
      const name = pair!.slice(0, eq);
      if (attrs.some((a) => a === "Max-Age=0")) store.delete(name);
      else store.set(name, pair!.slice(eq + 1));
    },
  };
}

function storage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    m,
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    removeItem: (k: string) => void m.delete(k),
  };
}

type FakePh = { calls: string[] } & Partial<PostHog>;

function fakePosthog(): FakePh {
  const calls: string[] = [];
  return {
    calls,
    init: ((key: string) => {
      calls.push(`init:${key}`);
      return undefined;
    }) as never,
    register: (() => calls.push("register")) as never,
    set_config: ((c: Record<string, unknown>) => void calls.push(`set_config:${Object.entries(c).map(([k, v]) => `${k}=${String(v)}`).join(",")}`)) as never,
    opt_out_capturing: () => void calls.push("opt_out"),
    opt_in_capturing: () => void calls.push("opt_in"),
    reset: () => void calls.push("reset"),
  };
}

/**
 * posthog-js 1.442 as far as consent goes: the opt-in/out marker lives in storage and is read on every check (missing
 * → the `opt_out_capturing_by_default` default); persistence is disabled while opted out with
 * `opt_out_persistence_by_default`; reset() deletes the marker and persists a fresh session; a capture persists the
 * session and queues a batch; failed batches wait in a retry queue; every send first asks rateLimiter.
 */
function modelPosthog(local: { m: Map<string, string> }, token = "phc_test") {
  const marker = `__ph_opt_in_out_${token}`;
  const config = { opt_out_capturing_by_default: false, opt_out_persistence_by_default: false };
  const batches: string[] = [];
  const retries: string[] = [];
  const sent: string[] = [];
  let session = 0;
  const optedOut = () => {
    const v = local.m.get(marker);
    return v === "0" || (v === undefined && config.opt_out_capturing_by_default);
  };
  const persistence = () => !(optedOut() && config.opt_out_persistence_by_default);
  const persistSession = () => {
    if (persistence()) local.m.set(`ph_${token}_posthog`, JSON.stringify({ $sesid: ++session }));
  };
  type Model = {
    rateLimiter: { isServerRateLimited: (k?: string) => boolean };
    set_config: (c: Partial<typeof config>) => void;
    opt_out_capturing: () => void;
    opt_in_capturing: () => void;
    reset: () => void;
    is_capturing: () => boolean;
    capture: (event: string) => void;
    tick: () => void;
    failNextSends: () => void;
    sent: string[];
  };
  const ph: Model = {
    rateLimiter: { isServerRateLimited: () => false },
    set_config: (c: Partial<typeof config>) => void Object.assign(config, c),
    opt_out_capturing: () => {
      local.m.set(marker, "0");
    },
    opt_in_capturing: () => {
      local.m.set(marker, "1");
      ph.capture("$opt_in");
    },
    reset: () => {
      local.m.delete(marker);
      persistSession();
    },
    is_capturing: () => !optedOut(),
    capture: (event: string) => {
      if (optedOut()) return;
      persistSession();
      batches.push(event);
    },
    /** The 3 s batch timer and the retry poller firing: what reaches /ingest. */
    tick: () => {
      for (const b of [...batches.splice(0), ...retries.splice(0)]) if (!ph.rateLimiter.isServerRateLimited("events")) sent.push(b);
    },
    failNextSends: () => retries.push(...batches.splice(0)),
    sent,
  };
  return ph;
}

function harness(over: Partial<ApplyDeps> = {}) {
  const log: string[] = [];
  const idleQueue: (() => void)[] = [];
  let loaded: PostHog | null = null;
  const cookies = jar();
  const local = storage();
  const session = storage();
  const tracked: unknown[] = [];
  const ph = fakePosthog();
  const deps: ApplyDeps = {
    posthogKey: "phc_test",
    idle: (fn) => idleQueue.push(fn),
    loadPosthog: (init) => {
      log.push("loadPosthog");
      init(ph as unknown as PostHog);
      loaded = ph as unknown as PostHog;
    },
    loadedPosthog: () => loaded,
    clearPosthogQueue: () => log.push("clearQueue"),
    startReplay: () => log.push("startReplay"),
    stopReplay: () => log.push("stopReplay"),
    trackChoice: (p) => tracked.push(p),
    jar: () => cookies,
    storages: () => [local, session],
    location: () => ({ pathname: "/blog/x", search: "?utm_source=news&utm_medium=email&email=a@b.co", hostname: "localhost", protocol: "http:" }),
    signedIn: () => false,
    ...over,
  };
  return { deps, log, idleQueue, cookies, local, session, tracked, ph, setLoaded: (p: PostHog | null) => (loaded = p) };
}

const cookieOf = (c: ConsentChoice) => consentCookieOf(c, { nowMs: 1_763_560_000_000, anonId: "AbCdEfGhIjKlMnOp" });

beforeEach(() => resetApplyForTests());

describe("bootConsent (page load with a stored choice)", () => {
  it("analytics on: loads PostHog once, on idle, with the consent init options", () => {
    const h = harness();
    bootConsent(ACCEPT_ALL, h.deps);
    assert.deepEqual(h.log, ["startReplay"]);
    assert.equal(h.idleQueue.length, 1);
    h.idleQueue[0]!();
    assert.deepEqual(h.log, ["startReplay", "loadPosthog"]);
    assert.deepEqual(h.ph.calls, ["init:phc_test", "register"]);
  });

  it("a stored choice without analytics: leftover PostHog keys are deleted at load", () => {
    const h = harness();
    h.cookies.store.set("ph_phc_old_posthog", "x");
    h.session.m.set("ph_phc_old_window_id", "w");
    bootConsent(NO_CONSENT, h.deps);
    assert.equal(h.cookies.store.size, 0);
    assert.equal(h.session.m.size, 0);
    assert.deepEqual(h.log, []);
  });

  it("nothing allowed (or no cookie): no loader, no replay, no first-touch cookie", () => {
    const h = harness();
    bootConsent(NO_CONSENT, h.deps);
    bootConsent(null, h.deps);
    assert.deepEqual(h.log, []);
    assert.equal(h.idleQueue.length, 0);
    assert.equal(h.cookies.store.has(FIRST_TOUCH_COOKIE), false);
  });

  it("without a PostHog key nothing loads (local, CI)", () => {
    const h = harness({ posthogKey: undefined });
    bootConsent({ analytics: true, replay: false, marketing: false }, h.deps);
    assert.equal(h.idleQueue.length, 0);
    assert.deepEqual(h.log, []);
  });
});

describe("changeConsent (a choice on this page)", () => {
  it("accept all: loads PostHog at once, starts Replay, tracks consent_choice once", () => {
    const h = harness();
    changeConsent(cookieOf(ACCEPT_ALL), null, { method: "accept_all", source: "banner" }, h.deps);
    assert.deepEqual(h.log, ["loadPosthog", "startReplay"]);
    assert.deepEqual(h.tracked, [{ analytics: true, replay: true, marketing: false, method: "accept_all", source: "banner" }]);
    assert.ok(h.cookies.store.has(FIRST_TOUCH_COOKIE));
  });

  it("reject: nothing loads, nothing is tracked", () => {
    const h = harness();
    changeConsent(cookieOf(NO_CONSENT), null, { method: "reject", source: "banner" }, h.deps);
    assert.deepEqual(h.log, []);
    assert.deepEqual(h.tracked, []);
  });

  // regression: consent-reject-leftover-posthog (staging pass 8-9-11 m9): a ph_*_posthog cookie from a visit before the
  // consent bar survived a first Reject (no earlier choice, so nothing was "withdrawn").
  it("reject with no earlier choice still deletes PostHog keys left from before; nothing loads", () => {
    const h = harness();
    h.cookies.store.set("ph_phc_old_posthog", "x");
    h.cookies.store.set("rc_consent", "kept");
    h.local.m.set("ph_phc_old_posthog", "{}");
    h.local.m.set("rc-theme", "dark");
    changeConsent(cookieOf(NO_CONSENT), null, { method: "reject", source: "banner" }, h.deps);
    assert.deepEqual([...h.cookies.store.keys()], ["rc_consent"]);
    assert.deepEqual([...h.local.m.keys()], ["rc-theme"]);
    assert.deepEqual(h.log, []);
    assert.deepEqual(h.ph.calls, []);
  });

  it("replay only: the Replay loader, no PostHog, no event", () => {
    const h = harness();
    changeConsent(cookieOf({ analytics: false, replay: true, marketing: false }), NO_CONSENT, { method: "save", source: "settings" }, h.deps);
    assert.deepEqual(h.log, ["startReplay"]);
    assert.deepEqual(h.tracked, []);
  });

  it("withdraw: the instance is stopped (opted out by default, opt_out, no reset), queue dropped, every ph_* key and rc_ft deleted, Replay stopped", () => {
    const h = harness();
    h.setLoaded(h.ph as unknown as PostHog);
    h.cookies.store.set("ph_phc_test_posthog", "x");
    h.cookies.store.set(FIRST_TOUCH_COOKIE, "path%3D%2F");
    h.cookies.store.set("rc_consent", "kept");
    h.cookies.store.set("__session", "kept");
    h.local.m.set("ph_phc_test_posthog", "{}");
    h.local.m.set("__ph_opt_in_out_phc_test", "1");
    h.local.m.set("rc-theme", "dark");
    h.session.m.set("ph_phc_test_window_id", "w");
    changeConsent(cookieOf({ analytics: false, replay: false, marketing: false }), ACCEPT_ALL, { method: "save", source: "settings" }, h.deps);
    assert.deepEqual(h.ph.calls, ["set_config:opt_out_capturing_by_default=true,opt_out_persistence_by_default=true", "opt_out"]);
    assert.deepEqual(h.log, ["clearQueue", "stopReplay"]);
    assert.deepEqual([...h.cookies.store.keys()].sort(), ["__session", "rc_consent"]);
    assert.deepEqual([...h.local.m.keys()], ["rc-theme"]);
    assert.equal(h.session.m.size, 0);
    assert.deepEqual(h.tracked, []);
  });

  it("consent again after a withdrawal on the same page: opt_in_capturing, no second load", () => {
    const h = harness();
    h.setLoaded(h.ph as unknown as PostHog);
    changeConsent(cookieOf(ACCEPT_ALL), NO_CONSENT, { method: "accept_all", source: "settings" }, h.deps);
    assert.deepEqual(h.ph.calls, ["set_config:opt_out_capturing_by_default=false,opt_out_persistence_by_default=false", "opt_in"]);
    assert.ok(!h.log.includes("loadPosthog"));
    assert.equal(h.tracked.length, 1);
  });

  // regression: staging 2026-12-04 major 1 — Accept all → Reject on the same page: PostHog re-created its cookie and
  // localStorage key within seconds (a new $sesid) and kept POSTing /ingest (a 503'd batch retried with retry_count=1).
  // The round-1 test above only checked that opt_out and reset were called; reset() itself undid the opt-out.
  it("Accept all then Reject on one page: nothing captured, persisted or sent afterwards (retries included)", () => {
    const h = harness();
    const ph = modelPosthog(h.local);
    h.setLoaded(ph as unknown as PostHog);
    changeConsent(cookieOf(ACCEPT_ALL), NO_CONSENT, { method: "accept_all", source: "settings" }, h.deps);
    ph.capture("$pageview");
    ph.failNextSends(); // /ingest answered 503: the batch waits for a retry
    ph.capture("play_cta_clicked"); // queued, not sent yet
    assert.ok(h.local.m.has("ph_phc_test_posthog"));

    changeConsent(cookieOf(NO_CONSENT), ACCEPT_ALL, { method: "reject", source: "settings" }, h.deps);
    assert.equal(ph.is_capturing(), false);
    ph.capture("$pageleave");
    ph.capture("$pageview");
    ph.tick(); // the batch timer and the retry poller fire after the Reject
    assert.equal(ph.sent.length, 0, "no request leaves the page after Reject");
    assert.deepEqual([...h.local.m.keys()].filter((k) => k.startsWith("ph_") || k.startsWith("__ph_")), [], "nothing re-created");

    // Accept again on the same page: capturing and sending resume.
    changeConsent(cookieOf(ACCEPT_ALL), NO_CONSENT, { method: "accept_all", source: "settings" }, h.deps);
    ph.capture("$pageview");
    ph.tick();
    assert.ok(ph.sent.includes("$pageview"));
  });

  it("a stored rejection at load deletes PostHog keys (analytics-boot calls bootConsent for every stored choice)", () => {
    const src = readFileSync(new URL("../analytics/analytics-boot.consent-on.tsx", import.meta.url), "utf8");
    assert.match(src, /if \(consent\) bootConsent\(consent\);/);
    assert.doesNotMatch(src, /consent\.analytics \|\| consent\.replay\) bootConsent/);
  });

  it("an unchanged category does nothing", () => {
    const h = harness();
    changeConsent(cookieOf(ACCEPT_ALL), ACCEPT_ALL, { method: "save", source: "settings" }, h.deps);
    assert.deepEqual(h.log, []);
    assert.deepEqual(h.tracked, []);
  });
});

describe("helpers", () => {
  it("PostHog init options: /ingest, no flags, no recording, no autocapture, persistence localStorage+cookie, share redaction", () => {
    const o = posthogInitOptions();
    assert.equal(o.api_host, "/ingest");
    assert.equal(o.advanced_disable_feature_flags, true);
    assert.equal(o.disable_session_recording, true);
    assert.equal(o.autocapture, false, "no clicked-element text (names) leaves the browser");
    assert.equal(o.persistence, "localStorage+cookie");
    assert.equal(o.person_profiles, "identified_only");
    assert.equal(typeof o.before_send, "function");
  });

  it("first touch: closed-charset UTM values and the path only (no email or other params, share codes redacted)", () => {
    const v = new URLSearchParams(firstTouchValue("/r/abcdEFGH12", "?utm_source=news&utm_campaign=a b&email=x@y.z&u=knight"));
    assert.equal(v.get("utm_source"), "news");
    assert.equal(v.get("utm_campaign"), null);
    assert.equal(v.get("email"), null);
    assert.equal(v.get("u"), null);
    assert.equal(v.get("path"), "/r/:code");
  });

  it("PostHog key names", () => {
    assert.ok(isPosthogKey("ph_phc_x_posthog"));
    assert.ok(isPosthogKey("__ph_opt_in_out_phc_x"));
    assert.ok(!isPosthogKey("rc_consent"));
    assert.ok(!isPosthogKey("phone"));
  });

  it("clearPosthogStorage leaves non-PostHog keys", () => {
    const h = harness();
    h.cookies.store.set("theme", "dark");
    h.cookies.store.set("ph_a", "1");
    clearPosthogStorage(h.deps);
    assert.deepEqual([...h.cookies.store.keys()], ["theme"]);
  });

  it("GPC: only an explicit true", () => {
    assert.equal(gpcEnabled({ globalPrivacyControl: true }), true);
    assert.equal(gpcEnabled({ globalPrivacyControl: false }), false);
    assert.equal(gpcEnabled({ globalPrivacyControl: "1" }), false);
    assert.equal(gpcEnabled({}), false);
    assert.equal(gpcEnabled(undefined), false);
  });
});

describe("the real Replay loader (default deps, a fake Sentry SDK through lib/sentry/lazy.ts)", () => {
  it("replay on → lazyLoadIntegration('replayIntegration') once, addIntegration with masking; stop on withdraw", async () => {
    const { loadSentry, resetSentryForTests } = await import("@/lib/sentry/lazy");
    const prevDsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://public@example.invalid/1";
    const calls: string[] = [];
    let added: unknown = null;
    const fake = {
      lazyLoadIntegration: async (name: string) => {
        calls.push(`lazy:${name}`);
        return (opts: unknown) => ({ name: "Replay", opts });
      },
      addIntegration: (i: unknown) => {
        calls.push("add");
        added = i;
      },
      getReplay: () => ({ stop: async () => void calls.push("stop") }),
    };
    try {
      resetSentryForTests();
      await loadSentry(async () => fake as never);
      bootConsent({ analytics: false, replay: true, marketing: false });
      bootConsent({ analytics: false, replay: true, marketing: false });
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(calls, ["lazy:replayIntegration", "add"]);
      const opts = (added as { opts: Record<string, unknown> }).opts;
      assert.equal(opts.maskAllText, true);
      assert.equal(opts.maskAllInputs, true);
      assert.equal(opts.blockAllMedia, true);
      changeConsent(cookieOf(NO_CONSENT), { analytics: false, replay: true, marketing: false }, { method: "reject", source: "settings" });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(calls.at(-1), "stop");
    } finally {
      resetSentryForTests();
      if (prevDsn === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
      else process.env.NEXT_PUBLIC_SENTRY_DSN = prevDsn;
    }
  });
});

// fix-r28
describe("first touch and super properties (fix-r28)", () => {
  it("the cookie holds the tab's FIRST page and the referring host, not the page the bar was answered on", () => {
    const h = harness({
      landing: () => ({ pathname: "/blog/how-we-grade", search: "?utm_source=Reddit&utm_campaign=launch-2027&gclid=abc", referrer: "https://old.reddit.com/r/chess/comments/x?q=1" }),
      location: () => ({ pathname: "/pricing", search: "", hostname: "www.playchess.tech", protocol: "https:" }),
    });
    changeConsent(cookieOf(ACCEPT_ALL), null, { method: "accept_all", source: "banner" }, h.deps);
    const v = new URLSearchParams(decodeURIComponent(h.cookies.store.get(FIRST_TOUCH_COOKIE)!));
    assert.deepEqual(Object.fromEntries(v), { utm_source: "Reddit", utm_campaign: "launch-2027", ref: "old.reddit.com", path: "/blog/how-we-grade" });
  });

  it("no cookie before consent, whatever the landing was; a rejection writes none", () => {
    const h = harness({ landing: () => ({ pathname: "/", search: "?utm_source=news", referrer: "https://t.co/x" }) });
    bootConsent(null, h.deps);
    changeConsent(cookieOf(NO_CONSENT), null, { method: "reject", source: "banner" }, h.deps);
    assert.equal(h.cookies.store.has(FIRST_TOUCH_COOKIE), false);
  });

  it("the referring host: a host only; this site, an IP, a bare name and junk are dropped", () => {
    assert.equal(referrerHostOf("https://www.google.com/search?q=chess+review", "www.playchess.tech"), "www.google.com");
    assert.equal(referrerHostOf("https://www.playchess.tech/pricing", "www.playchess.tech"), null);
    assert.equal(referrerHostOf("http://192.168.1.4/x", "www.playchess.tech"), null);
    assert.equal(referrerHostOf("http://localhost:3000/", "www.playchess.tech"), null);
    assert.equal(referrerHostOf("not a url", "www.playchess.tech"), null);
    assert.equal(referrerHostOf("", "www.playchess.tech"), null);
    assert.equal(new URLSearchParams(firstTouchValue("/", "", "t.co")).get("ref"), "t.co");
    assert.equal(new URLSearchParams(firstTouchValue("/", "")).get("ref"), null);
  });

  it("super properties are registered inside PostHog's `loaded` callback (before the first $pageview), once", () => {
    const calls: string[] = [];
    const ph = {
      init: (_key: string, options: { loaded?: (p: unknown) => void }) => {
        calls.push("init:start");
        options.loaded?.(ph);
        calls.push("pageview"); // posthog-js captures the first $pageview after `loaded` returns
      },
      register: (props: Record<string, unknown>) => void calls.push(`register:${String(props.app_env !== undefined)}`),
    };
    initPosthogWithConsent("phc_test", false)(ph as unknown as PostHog);
    assert.deepEqual(calls, ["init:start", "register:true", "pageview"]);
  });

  it("regression: member-state-unknown-at-first-capture (fix-r29): init keeps the persisted member_state of a signed-in browser", () => {
    const registered: Record<string, unknown>[] = [];
    const ph = {
      init: (_key: string, options: { loaded?: (p: unknown) => void }) => options.loaded?.(ph),
      get_property: (name: string) => (name === "member_state" ? "member" : undefined),
      register: (props: Record<string, unknown>) => void registered.push(props),
    };
    initPosthogWithConsent("phc_test", true)(ph as unknown as PostHog);
    assert.equal(registered[0]!.member_state, "member");
    registered.length = 0;
    initPosthogWithConsent("phc_test", false)(ph as unknown as PostHog);
    assert.equal(registered[0]!.member_state, "unknown", "signed out: never a stale value");
  });
});
