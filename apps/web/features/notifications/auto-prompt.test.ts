// The pre-permission prompt's automatic entry points (phase-10 plan §4.11; verify-1 M6): host mounted (account-v3),
// the browser can still ask, one automatic prompt per device across review_complete and bank_add, none for 30 days
// after "Not now", and the challenge click always (when the browser can ask).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { autoPromptAllowed, markAutoPromptShown, onNotifPromptHostChange, registerNotifPromptHost, type AutoPromptEnv } from "./auto-prompt";
import { snoozeNotifPrompt } from "./dismissals";

function kv() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}
const NOW = Date.parse("2026-12-02T12:00:00Z");
const env = (over: Partial<AutoPromptEnv> = {}): AutoPromptEnv => ({ hostMounted: true, permission: "default", iosBrowser: false, navigating: false, store: kv(), now: NOW, ...over });

describe("notification prompt: automatic entry points", () => {
  it("needs the host (account-v3) and a browser that can still ask", () => {
    assert.equal(autoPromptAllowed("review_complete", env()), true);
    assert.equal(autoPromptAllowed("review_complete", env({ hostMounted: false })), false, "flag off: no host, never");
    assert.equal(autoPromptAllowed("review_complete", env({ permission: "granted" })), false);
    assert.equal(autoPromptAllowed("bank_add", env({ permission: "denied" })), false);
    assert.equal(autoPromptAllowed("review_complete", env({ permission: null })), false, "no Notification API");
    assert.equal(autoPromptAllowed("review_complete", env({ permission: null, iosBrowser: true })), true, "iPhone Safari: the install-first state");
  });

  it("one automatic prompt per device across the two moments; none for 30 days after Not now", () => {
    const store = kv();
    assert.equal(autoPromptAllowed("review_complete", env({ store })), true);
    markAutoPromptShown("review_complete", store, NOW);
    assert.equal(autoPromptAllowed("review_complete", env({ store })), false);
    assert.equal(autoPromptAllowed("bank_add", env({ store })), false, "the first review OR the first bank add, once");
    const snoozed = kv();
    snoozeNotifPrompt(snoozed, NOW);
    assert.equal(autoPromptAllowed("bank_add", env({ store: snoozed, now: NOW + 29 * 86_400_000 })), false);
    assert.equal(autoPromptAllowed("bank_add", env({ store: snoozed, now: NOW + 31 * 86_400_000 })), true);
  });

  // regression: CI run 53246538382 (weakness/drill.spec): the prompt opened by a bank add cancelled the navigation of
  // the "Start drill" click, and the member stayed on the page.
  it("neither automatic moment opens it while an in-app navigation is on its way; the next one does", () => {
    const store = kv();
    for (const entry of ["review_complete", "bank_add"] as const) {
      assert.equal(autoPromptAllowed(entry, env({ store, navigating: true })), false);
      assert.equal(autoPromptAllowed(entry, env({ store })), true);
    }
    assert.equal(autoPromptAllowed("challenge", env({ store, navigating: true })), true, "the member's own click");
  });

  it("the challenge click opens it whenever the browser can ask (no once-rule, no snooze)", () => {
    const store = kv();
    markAutoPromptShown("review_complete", store, NOW);
    snoozeNotifPrompt(store, NOW);
    assert.equal(autoPromptAllowed("challenge", env({ store })), true);
    markAutoPromptShown("challenge", store, NOW);
    assert.equal(autoPromptAllowed("challenge", env({ store })), true);
    assert.equal(autoPromptAllowed("challenge", env({ store, permission: "granted" })), false);
  });
});

describe("prompt host changes (verify-2 TQ7)", () => {
  it("a host mounting or unmounting tells the listeners, so a page asked before the lazy host loaded asks again", () => {
    let calls = 0;
    const off = onNotifPromptHostChange(() => calls++);
    const unregister = registerNotifPromptHost();
    assert.equal(calls, 1);
    unregister();
    assert.equal(calls, 2);
    off();
    registerNotifPromptHost()();
    assert.equal(calls, 2, "an unsubscribed listener hears nothing");
  });
});
