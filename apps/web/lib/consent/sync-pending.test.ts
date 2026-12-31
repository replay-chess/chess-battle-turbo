// The consent account sync's tab markers (lib/consent/sync-pending.ts; FIX-1, verify-2 security N1).
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  CONSENT_ANON_CHOICE_KEY,
  CONSENT_SYNC_PENDING_KEY,
  anonChoiceId,
  clearConsentSyncMarkers,
  markAnonChoice,
  markConsentSyncPending,
  readAnonChoice,
  takeConsentSyncPending,
} from "./sync-pending";

const COOKIE = { at: 1795000000, anonId: "anonAnonAnonAn01" };

function memorySession() {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

describe("consent sync markers", () => {
  let store: ReturnType<typeof memorySession>;
  beforeEach(() => {
    store = memorySession();
    (globalThis as { window?: unknown }).window = { sessionStorage: store };
  });
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("a signed-out answer names its cookie (time and anonymous id)", () => {
    assert.equal(readAnonChoice(), null);
    markAnonChoice(COOKIE);
    assert.equal(store.m.get(CONSENT_ANON_CHOICE_KEY), "1795000000:anonAnonAnonAn01");
    assert.equal(readAnonChoice(), anonChoiceId(COOKIE));
  });

  it("the pending flag is taken once", () => {
    markConsentSyncPending();
    assert.equal(takeConsentSyncPending(), true);
    assert.equal(takeConsentSyncPending(), false);
  });

  it("sign-out clears both; after a sync only the anonymous one goes", () => {
    markAnonChoice(COOKIE);
    markConsentSyncPending();
    clearConsentSyncMarkers("anon");
    assert.equal(readAnonChoice(), null);
    assert.equal(store.m.get(CONSENT_SYNC_PENDING_KEY), "1");
    markAnonChoice(COOKIE);
    clearConsentSyncMarkers();
    assert.equal(store.m.size, 0);
  });

  it("no window or a throwing storage: nothing breaks, nothing is read", () => {
    (globalThis as { window?: unknown }).window = {
      get sessionStorage(): Storage {
        throw new Error("blocked");
      },
    };
    markAnonChoice(COOKIE);
    clearConsentSyncMarkers();
    assert.equal(readAnonChoice(), null);
    delete (globalThis as { window?: unknown }).window;
    assert.equal(readAnonChoice(), null);
  });
});
