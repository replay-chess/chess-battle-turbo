// worker/update.ts (fix-r2, staging 2026-12-04 M2/F2): a new worker takes over at once only when every open window is a
// public, auth or system page; any (app) page keeps the update prompt's rule (wait for Refresh, never mid-game).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSafePage, mayTakeOverNow, wantsSkipWaiting } from "./update";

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
