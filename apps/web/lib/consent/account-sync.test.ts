// The consent account sync (FIX-1, verify-1 correctness 5): a choice made signed out reaches the account once.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accountBodyOf, sessionSubject, syncDeviceChoiceToAccount, SYNCED_KEY_PREFIX, type AccountSyncDeps } from "./account-sync";
import type { ConsentCookie } from "./cookie";
import { anonChoiceId } from "./sync-pending";

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload: object) => `${b64({ alg: "RS256" })}.${b64(payload)}.sig`;
const SIGNED_IN = `__client_uat=1795000000; __session=${jwt({ sub: "user_abc123" })}`;
const COOKIE: ConsentCookie = { v: "v1", analytics: true, replay: false, marketing: false, at: 1795000000, anonId: "anonAnonAnonAn01" };

function memoryStorage() {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

function deps(over: Partial<AccountSyncDeps> = {}) {
  const calls = { read: 0, put: [] as unknown[] };
  const storage = memoryStorage();
  const d: AccountSyncDeps = {
    cookie: () => SIGNED_IN,
    consent: () => COOKIE,
    storage,
    anonChoice: () => anonChoiceId(COOKIE),
    read: async () => {
      calls.read++;
      return { ok: true, consent: null };
    },
    put: async (body) => {
      calls.put.push(body);
      return { v: 1, analytics: true, replay: false, marketing: false, at: "2026-11-20T00:00:00.000Z", source: "banner" };
    },
    ...over,
  };
  return { d, calls, storage };
}

describe("consent account sync", () => {
  it("the session subject comes from the (suffixed) session token; garbage is no subject", () => {
    assert.equal(sessionSubject(SIGNED_IN), "user_abc123");
    assert.equal(sessionSubject(`__session_ab12cd34=${jwt({ sub: "user_x" })}; __session=${jwt({ sub: "user_stale" })}`), "user_x");
    assert.equal(sessionSubject("__session=not-a-jwt"), null);
    assert.equal(sessionSubject(`__session=${jwt({ sub: "bad id!" })}`), null);
    assert.equal(sessionSubject(""), null);
  });

  it("the body: the cookie's categories, the method they imply, source banner", () => {
    assert.deepEqual(accountBodyOf(COOKIE), { v: 1, analytics: true, replay: false, marketing: false, method: "save", source: "banner" });
    assert.equal(accountBodyOf({ ...COOKIE, analytics: false }).method, "reject");
    assert.equal(accountBodyOf({ ...COOKIE, replay: true, marketing: true }).method, "accept_all");
  });

  it("an account with no stored choice gets this device's, once per device and account", async () => {
    const { d, calls, storage } = deps();
    assert.equal(await syncDeviceChoiceToAccount(d), "stored");
    assert.deepEqual(calls.put, [accountBodyOf(COOKIE)]);
    assert.equal(storage.m.get(`${SYNCED_KEY_PREFIX}user_abc123`), "1");
    assert.equal(await syncDeviceChoiceToAccount(d), "done_before");
    assert.equal(calls.read, 1, "no second read");
  });

  it("an account that already has a choice keeps it (it may be newer, from another device)", async () => {
    const { d, calls } = deps({ read: async () => ({ ok: true, consent: { v: 1, analytics: false, replay: false, marketing: false, at: "x", source: "settings" } }) });
    assert.equal(await syncDeviceChoiceToAccount(d), "account_has_choice");
    assert.deepEqual(calls.put, []);
  });

  it("a failed read or write writes nothing and is tried again later", async () => {
    const failedRead = deps({ read: async () => ({ ok: false, consent: null }) });
    assert.equal(await syncDeviceChoiceToAccount(failedRead.d), "failed");
    assert.deepEqual(failedRead.calls.put, []);
    assert.equal(failedRead.storage.m.size, 0);
    const failedPut = deps({ put: async () => null });
    assert.equal(await syncDeviceChoiceToAccount(failedPut.d), "failed");
    assert.equal(failedPut.storage.m.size, 0);
  });

  it("no choice on the device, or signed out: nothing at all", async () => {
    const none = deps({ consent: () => null });
    assert.equal(await syncDeviceChoiceToAccount(none.d), "no_choice");
    const out = deps({ cookie: () => "__client_uat=0" });
    assert.equal(await syncDeviceChoiceToAccount(out.d), "signed_out");
    assert.equal(none.calls.read + out.calls.read, 0);
  });

  it("a cookie this tab's signed-out visitor did not write is never copied to the account (verify-2 security N1)", async () => {
    // Member A accepted all on a shared browser, signed out (the device cookie stays); member B signs in on it.
    const aCookie: ConsentCookie = { ...COOKIE, analytics: true, replay: true, marketing: true, at: 1763560000, anonId: "AbCdEfGhIjKlMnOp" };
    const noMarker = deps({ consent: () => aCookie, anonChoice: () => null });
    assert.equal(await syncDeviceChoiceToAccount(noMarker.d), "not_this_visitors");
    // A marker for another answer (an older cookie this tab wrote, since replaced) is not this cookie's either.
    const otherMarker = deps({ consent: () => aCookie, anonChoice: () => anonChoiceId(COOKIE) });
    assert.equal(await syncDeviceChoiceToAccount(otherMarker.d), "not_this_visitors");
    for (const r of [noMarker, otherMarker]) {
      assert.equal(r.calls.read, 0, "not even a read");
      assert.deepEqual(r.calls.put, []);
      assert.equal(r.storage.m.size, 0);
    }
  });
});
