// worker/update.ts (fix-r2, staging 2026-12-04 M2/F2): a new worker takes over at once only when every open window is a
// public, auth or system page; any (app) page keeps the update prompt's rule (wait for Refresh, never mid-game).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSafePage, mayTakeOverNow, takeOverIfSafe, wantsSkipWaiting, wantsTakeOverCheck } from "./update";

const ORIGIN = "https://app.example";
const windows = (...paths: string[]) => ({
  matchAll: async () => paths.map((p) => ({ url: `${ORIGIN}${p}`, postMessage: () => undefined })),
});

describe("which pages a worker swap cannot hurt", () => {
  it("public, auth and system pages", () => {
    for (const p of ["/", "/pricing", "/pricing?from=legend", "/about", "/help", "/contact", "/terms", "/blog", "/blog/how-we-grade-moves", "/legends", "/legends/paul-morphy", "/openings/italian-game", "/sign-in", "/sign-in/factor-one", "/sign-up", "/offline", "/maintenance", "/r/abc123"]) {
      assert.equal(isSafePage(`${ORIGIN}${p}`), true, p);
    }
  });
  it("never an (app) page, a drill, a lesson or an unknown path", () => {
    for (const p of ["/home", "/play", "/play/legend/opera-game", "/game/cmx8e5i3d84iqg6rsuiyirynp", "/train/bank/session", "/review/x/coach", "/learn/lessons/morphy-opera-game", "/learn/openings/drill/italian-game", "/onboarding", "/checkout", "/settings", "/pricingx", "/abouts", "/s/ga0qdbct"]) {
      assert.equal(isSafePage(`${ORIGIN}${p}`), false, p);
    }
    assert.equal(isSafePage("not a url"), false);
  });
});

describe("mayTakeOverNow", () => {
  it("signed-out visitor on public pages only: take over (the old worker would otherwise stay for good)", async () => {
    assert.equal(await mayTakeOverNow(windows("/pricing", "/about")), true);
    assert.equal(await mayTakeOverNow(windows()), true, "no window open");
  });
  it("any (app) window open: wait for the prompt", async () => {
    assert.equal(await mayTakeOverNow(windows("/pricing", "/game/cmx8e5i3d84iqg6rsuiyirynp")), false);
    assert.equal(await mayTakeOverNow(windows("/learn/openings/drill/italian-game")), false);
  });
  it("cannot list the windows: wait", async () => {
    assert.equal(await mayTakeOverNow({ matchAll: async () => Promise.reject(new Error("x")) }), false);
  });
  it("SKIP_WAITING from the prompt still applies", () => {
    assert.equal(wantsSkipWaiting({ type: "SKIP_WAITING" }), true);
    assert.equal(wantsSkipWaiting({ type: "PURGE_USER" }), false);
  });
});

// fix-r4 (staging 2026-12-15 finding 6): the rule was checked only at install, so a window that was not public at that
// moment kept the new worker waiting for good. The pages ask again (lib/pwa/take-over.ts); these are the window lists
// the worker sees in practice, at install and at a later ask.
describe("takeOverIfSafe: install, then the pages' later asks", () => {
  const scopeWith = (lists: string[][]) => {
    let call = 0;
    const skipped: number[] = [];
    return {
      skipped,
      scope: {
        clients: { matchAll: async () => (lists[Math.min(call++, lists.length - 1)] ?? []).map((p) => ({ url: `${ORIGIN}${p}`, postMessage: () => undefined })) },
        skipWaiting: async () => {
          skipped.push(call);
        },
      },
    };
  };

  it("sign-out from the app: at install the window still shows the page being left; the next public page's ask takes over", async () => {
    const { scope, skipped } = scopeWith([["/home"], ["/"]]);
    assert.equal(await takeOverIfSafe(scope), false, "install: /home is still the window's URL");
    assert.deepEqual(skipped, []);
    assert.equal(await takeOverIfSafe(scope), true, "the ask from / after it loaded");
    assert.equal(skipped.length, 1);
  });

  it("another tab of the app shell: waits while it is open, takes over at the first ask after it closed", async () => {
    const { scope, skipped } = scopeWith([["/pricing", "/play"], ["/about", "/game/cmx8e5i3d84iqg6rsuiyirynp"], ["/about"]]);
    assert.equal(await takeOverIfSafe(scope), false);
    assert.equal(await takeOverIfSafe(scope), false, "an ask from the public tab changes nothing while a game is open");
    assert.equal(await takeOverIfSafe(scope), true);
    assert.equal(skipped.length, 1);
  });

  it("public pages with queries and hashes, auth pages with a return path, a shared review, no window at all", async () => {
    for (const list of [["/?plan=yearly", "/pricing#faq"], ["/sign-in?redirect_url=%2Fhome", "/sign-up?source=nav"], ["/r/b0apdw5a"], []]) {
      const { scope } = scopeWith([list]);
      assert.equal(await takeOverIfSafe(scope), true, list.join(", ") || "none");
    }
  });

  it("an unknown path (a 404 window) or a member's settings keep it waiting; a failed listing never takes over", async () => {
    for (const list of [["/", "/zz-not-a-page"], ["/settings/account"]]) {
      const { scope } = scopeWith([list]);
      assert.equal(await takeOverIfSafe(scope), false, list.join(", "));
    }
    let skipped = false;
    assert.equal(await takeOverIfSafe({ clients: { matchAll: async () => Promise.reject(new Error("x")) }, skipWaiting: async () => void (skipped = true) }), false);
    assert.equal(skipped, false);
  });

  it("the ask message is recognised; other messages are not", () => {
    assert.equal(wantsTakeOverCheck({ type: "TAKE_OVER_IF_SAFE" }), true);
    assert.equal(wantsTakeOverCheck({ type: "SKIP_WAITING" }), false);
    assert.equal(wantsTakeOverCheck("TAKE_OVER_IF_SAFE"), false);
    assert.equal(wantsSkipWaiting({ type: "TAKE_OVER_IF_SAFE" }), false, "an ask is never an unconditional skipWaiting");
  });
});
