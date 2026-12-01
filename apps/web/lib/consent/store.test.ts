// lib/consent/store.ts: gate off = everything allowed (today's telemetry, R0.1); gate on = default deny until the
// cookie allows a category; setConsent notifies with (next, prev); refresh picks up another tab's cookie.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { serializeConsent, type ConsentCookie } from "./cookie";
import {
  analyticsAllowed,
  consentGateOn,
  getConsent,
  refreshConsentFromCookie,
  replayAllowed,
  resetConsentStoreForTests,
  setConsent,
  subscribeConsent,
} from "./store";

const ANON = "AbCdEfGhIjKlMnOp";
const yes: ConsentCookie = { v: "v1", analytics: true, replay: false, marketing: false, at: 100, anonId: ANON };

function withDocumentCookie(value: string): () => void {
  const g = globalThis as unknown as { document?: { cookie: string } };
  const had = "document" in g;
  const prev = g.document;
  g.document = { cookie: value };
  return () => {
    if (had) g.document = prev;
    else delete g.document;
  };
}

afterEach(() => resetConsentStoreForTests());

describe("consent store", () => {
  it("gate off (NEXT_PUBLIC_CONSENT_BAR off): analytics and replay allowed without a cookie", () => {
    resetConsentStoreForTests({ gateOn: false });
    assert.equal(consentGateOn(), false);
    assert.equal(getConsent(), null);
    assert.equal(analyticsAllowed(), true);
    assert.equal(replayAllowed(), true);
  });

  it("gate on: default deny, then the cookie's categories", () => {
    const restore = withDocumentCookie("");
    try {
      resetConsentStoreForTests({ gateOn: true });
      assert.equal(analyticsAllowed(), false);
      assert.equal(replayAllowed(), false);
      setConsent(yes);
      assert.equal(analyticsAllowed(), true);
      assert.equal(replayAllowed(), false);
    } finally {
      restore();
    }
  });

  it("reads the cookie once at first use", () => {
    const restore = withDocumentCookie(`rc_consent=${serializeConsent(yes)}`);
    try {
      resetConsentStoreForTests({ gateOn: true });
      assert.deepEqual(getConsent(), yes);
      assert.equal(analyticsAllowed(), true);
    } finally {
      restore();
    }
  });

  it("notifies (next, prev) and stops after unsubscribe", () => {
    resetConsentStoreForTests({ gateOn: true });
    const seen: [ConsentCookie | null, ConsentCookie | null][] = [];
    const off = subscribeConsent((n, p) => seen.push([n, p]));
    setConsent(yes);
    setConsent(null);
    off();
    setConsent(yes);
    assert.deepEqual(seen, [
      [yes, null],
      [null, yes],
    ]);
  });

  it("refresh picks up a choice another tab wrote, and is quiet when nothing changed", () => {
    const g = globalThis as unknown as { document?: { cookie: string } };
    const restore = withDocumentCookie("");
    try {
      resetConsentStoreForTests({ gateOn: true });
      let calls = 0;
      subscribeConsent(() => calls++);
      assert.equal(refreshConsentFromCookie(), null);
      assert.equal(calls, 0);
      g.document!.cookie = `rc_consent=${serializeConsent(yes)}`;
      assert.deepEqual(refreshConsentFromCookie(), yes);
      assert.equal(calls, 1);
      refreshConsentFromCookie();
      assert.equal(calls, 1);
    } finally {
      restore();
    }
  });

  it("a throwing listener does not stop the others", () => {
    resetConsentStoreForTests({ gateOn: true });
    let reached = false;
    subscribeConsent(() => {
      throw new Error("boom");
    });
    subscribeConsent(() => {
      reached = true;
    });
    setConsent(yes);
    assert.equal(reached, true);
  });
});
