// The pending sign-in marker (phase-11 plan §10.1 auth_signin_completed after a Client Trust / second-factor step).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SIGN_IN_PENDING_KEY, markSignInPending, takeSignInPending } from "./sign-in-pending";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

describe("sign-in pending marker", () => {
  it("round-trips once", () => {
    const s = memory();
    markSignInPending("password", s, 1_000);
    assert.equal(takeSignInPending(s, 2_000), "password");
    assert.equal(takeSignInPending(s, 2_000), null);
  });

  it("ignores a stale, future or malformed marker and removes it", () => {
    const s = memory();
    markSignInPending("google", s, 0);
    assert.equal(takeSignInPending(s, 31 * 60_000), null);
    assert.equal(s.m.has(SIGN_IN_PENDING_KEY), false);
    s.setItem(SIGN_IN_PENDING_KEY, JSON.stringify({ method: "password", at: 10 * 60_000 }));
    assert.equal(takeSignInPending(s, 0), null);
    s.setItem(SIGN_IN_PENDING_KEY, "{not json");
    assert.equal(takeSignInPending(s, 0), null);
    s.setItem(SIGN_IN_PENDING_KEY, JSON.stringify({ method: "email@example.com", at: 0 }));
    assert.equal(takeSignInPending(s, 0), null);
  });

  it("never throws when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    assert.doesNotThrow(() => markSignInPending("password", blocked));
    assert.equal(takeSignInPending(blocked), null);
    assert.equal(takeSignInPending(null), null);
  });
});
