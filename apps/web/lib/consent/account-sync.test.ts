// The consent account sync (FIX-1, verify-1 correctness 5; verify-2 security N1; review round 3): a choice this tab's
// signed-out visitor made reaches the account; otherwise the account's stored choice wins, and another person's device
// cookie is never written to an account.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accountBodyOf, cookieIsNewer, sessionSubject, syncDeviceChoiceToAccount, syncFinished, type AccountSyncDeps } from "./account-sync";
import type { StoredConsent } from "./client";
import type { ConsentCookie } from "./cookie";
import { anonChoiceId } from "./sync-pending";

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload: object) => `${b64({ alg: "RS256" })}.${b64(payload)}.sig`;
const signedInAs = (sub: string) => `__client_uat=1795000000; __session=${jwt({ sub })}`;
const SIGNED_IN = signedInAs("user_abc123");
const COOKIE: ConsentCookie = { v: "v1", analytics: true, replay: false, marketing: false, at: 1795000000, anonId: "anonAnonAnonAn01" };
const stored = (o: Partial<StoredConsent> = {}): StoredConsent => ({
  v: 1,
  analytics: false,
  replay: false,
  marketing: false,
  at: "2026-11-01T00:00:00.000Z",
  source: "settings",
  ...o,
});

/** A device (cookie jar + this tab's markers) and the accounts' stored choices, driven by the real sync. */
function deps(over: Partial<AccountSyncDeps> = {}, account: StoredConsent | null = null) {
  const calls = { read: 0, put: [] as unknown[], adopt: [] as StoredConsent[] };
  const d: AccountSyncDeps = {
    cookie: () => SIGNED_IN,
    consent: () => COOKIE,
    anonChoice: () => anonChoiceId(COOKIE),
    read: async () => {
      calls.read++;
      return { ok: true, consent: account };
    },
    put: async (body) => {
      calls.put.push(body);
      return stored({ analytics: true, at: "2026-11-20T00:00:00.000Z", source: "banner" });
    },
    adopt: (s) => void calls.adopt.push(s),
    ...over,
  };
  return { d, calls };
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
    assert.equal(accountBodyOf({ ...COOKIE, replay: true, marketing: false }).method, "accept_all", "the bar's Accept all (marketing stays off)");
  });

  it("this tab's signed-out answer and an account with no stored choice: the account gets it (PUT), nothing adopted", async () => {
    const { d, calls } = deps();
    assert.equal(await syncDeviceChoiceToAccount(d), "stored");
    assert.deepEqual(calls.put, [accountBodyOf(COOKIE)]);
    assert.deepEqual(calls.adopt, []);
  });

  it("this tab's answer is newer than the account's: it replaces it; an older one does not, the account's wins", async () => {
    const older = deps({}, stored({ at: "2026-01-01T00:00:00.000Z" }));
    assert.equal(await syncDeviceChoiceToAccount(older.d), "stored");
    assert.equal(older.calls.put.length, 1);
    // The account changed its choice on another device after this tab's answer (COOKIE.at is 2026-11-18T…).
    const newer = deps({}, stored({ at: "2026-12-01T00:00:00.000Z" }));
    assert.equal(await syncDeviceChoiceToAccount(newer.d), "adopted");
    assert.deepEqual(newer.calls.put, []);
    assert.equal(newer.calls.adopt.length, 1);
    assert.equal(cookieIsNewer(COOKIE, stored({ at: "not a date" })), true);
  });

  it("the device already holds the account's choice: nothing written, nothing adopted", async () => {
    const { d, calls } = deps({ anonChoice: () => null }, stored({ analytics: true, at: "2026-12-01T00:00:00.000Z" }));
    assert.equal(await syncDeviceChoiceToAccount(d), "account_has_choice");
    assert.deepEqual(calls.put, []);
    assert.deepEqual(calls.adopt, []);
  });

  it("a failed read or write changes nothing and keeps the markers for a retry", async () => {
    const failedRead = deps({ read: async () => ({ ok: false, consent: null }) });
    assert.equal(await syncDeviceChoiceToAccount(failedRead.d), "failed");
    assert.deepEqual(failedRead.calls.put, []);
    assert.deepEqual(failedRead.calls.adopt, []);
    const failedPut = deps({ put: async () => null });
    assert.equal(await syncDeviceChoiceToAccount(failedPut.d), "failed");
    assert.equal(syncFinished("failed"), false);
    assert.equal(syncFinished("signed_out"), false);
    for (const r of ["stored", "adopted", "account_has_choice", "not_this_visitors", "no_choice"] as const) assert.equal(syncFinished(r), true, r);
  });

  it("signed out: no read at all; no choice anywhere: the bar asks (nothing written)", async () => {
    const out = deps({ cookie: () => "__client_uat=0" });
    assert.equal(await syncDeviceChoiceToAccount(out.d), "signed_out");
    assert.equal(out.calls.read, 0);
    const none = deps({ consent: () => null, anonChoice: () => null });
    assert.equal(await syncDeviceChoiceToAccount(none.d), "no_choice");
    assert.deepEqual(none.calls.put, []);
    assert.deepEqual(none.calls.adopt, []);
  });

  it("a new device with no cookie: the account's stored choice is adopted", async () => {
    const acct = stored({ analytics: true, replay: true });
    const { d, calls } = deps({ consent: () => null, anonChoice: () => null }, acct);
    assert.equal(await syncDeviceChoiceToAccount(d), "adopted");
    assert.deepEqual(calls.adopt, [acct]);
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
      assert.deepEqual(r.calls.put, [], "never written to B's account");
      assert.deepEqual(r.calls.adopt, [], "B has no stored choice: the device keeps its device-level choice");
    }
  });
});

// Two accounts on one device (review round 3): a small model of the browser (one cookie jar, one tab's sessionStorage
// markers) and of the server (each account's stored choice), driven through the real sync, exactly as the bar, the
// sign-in flows and sign-out drive it.
describe("consent account sync · two accounts on one device", () => {
  function device() {
    let cookie: ConsentCookie | null = null;
    let anon: string | null = null;
    let session: string | null = null;
    const accounts = new Map<string, StoredConsent>();
    const writes: { sub: string; body: unknown }[] = [];
    let n = 0;
    const answerBar = (choice: Pick<ConsentCookie, "analytics" | "replay" | "marketing">) => {
      n += 1;
      cookie = { v: "v1", ...choice, at: 1795000000 + n * 60, anonId: cookie?.anonId ?? "DeviceDeviceDev1" };
      // The bar (ConsentRoot `choose`): signed out → this tab's marker; signed in → straight to the account.
      if (!session) anon = anonChoiceId(cookie);
      else accounts.set(session, stored({ ...choice, at: new Date(cookie.at * 1000).toISOString(), source: "banner" }));
    };
    const signIn = async (sub: string) => {
      session = sub;
      const result = await syncDeviceChoiceToAccount({
        cookie: () => signedInAs(sub),
        consent: () => cookie,
        anonChoice: () => anon,
        read: async () => ({ ok: true, consent: accounts.get(sub) ?? null }),
        put: async (body) => {
          writes.push({ sub, body });
          const s = stored({ ...body, at: new Date().toISOString(), source: "banner" });
          accounts.set(sub, s);
          return s;
        },
        adopt: (s) => {
          cookie = { v: "v1", analytics: s.analytics, replay: s.replay, marketing: s.marketing, at: Math.floor(Date.parse(s.at) / 1000), anonId: cookie?.anonId ?? "DeviceDeviceDev1" };
        },
      });
      if (syncFinished(result)) anon = null;
      return result;
    };
    // signOutEverywhere: the cookie stays (a device choice), the tab's markers go.
    const signOut = () => {
      session = null;
      anon = null;
    };
    return { answerBar, signIn, signOut, accounts, writes, cookie: () => cookie, newTab: () => void (anon = null) };
  }
  const ALL = { analytics: true, replay: true, marketing: false };
  const NONE = { analytics: false, replay: false, marketing: false };

  it("A accepts signed out and signs in (stored); B signs in after A signs out: B's account gets nothing, the device keeps A's", async () => {
    const dev = device();
    dev.answerBar(ALL);
    assert.equal(await dev.signIn("user_A"), "stored");
    dev.signOut();
    assert.equal(await dev.signIn("user_B"), "not_this_visitors");
    assert.equal(dev.accounts.has("user_B"), false, "no proof row says B clicked anything");
    assert.deepEqual(dev.writes.map((w) => w.sub), ["user_A"]);
  });

  it("B has a stored rejection: on A's accepting device B's rejection wins (the cookie becomes B's), and it is not written anywhere", async () => {
    const dev = device();
    dev.accounts.set("user_B", stored({ ...NONE, at: "2026-10-01T00:00:00.000Z", source: "banner" }));
    dev.answerBar(ALL);
    assert.equal(await dev.signIn("user_A"), "stored");
    dev.signOut();
    assert.equal(await dev.signIn("user_B"), "adopted");
    assert.equal(dev.cookie()?.analytics, false, "B is not tracked under A's consent");
    assert.equal(dev.cookie()?.replay, false);
    assert.deepEqual(dev.accounts.get("user_A")?.analytics, true, "A's account untouched");
    assert.deepEqual(dev.writes.map((w) => w.sub), ["user_A"]);
    // A signs back in: A's own stored choice comes back onto the device.
    dev.signOut();
    assert.equal(await dev.signIn("user_A"), "adopted");
    assert.equal(dev.cookie()?.analytics, true);
  });

  it("A answered signed out in another tab (the marker is per tab): B signing in on a new tab gets nothing from it", async () => {
    const dev = device();
    dev.answerBar(ALL);
    dev.newTab();
    assert.equal(await dev.signIn("user_B"), "not_this_visitors");
    assert.equal(dev.writes.length, 0);
  });

  it("A answers signed out but B signs in on that same tab (same browser session): attached, as the plan allows", async () => {
    const dev = device();
    dev.answerBar(NONE);
    assert.equal(await dev.signIn("user_B"), "stored");
    assert.deepEqual(dev.writes, [{ sub: "user_B", body: { v: 1, ...NONE, method: "reject", source: "banner" } }]);
    // Spent: B signs out and C signs in on the tab: nothing more is written.
    dev.signOut();
    assert.equal(await dev.signIn("user_C"), "not_this_visitors");
    assert.equal(dev.writes.length, 1);
  });

  it("a signed-in answer goes to that account only; the next account's stored choice still wins on the device", async () => {
    const dev = device();
    dev.accounts.set("user_B", stored({ ...ALL, at: "2026-09-01T00:00:00.000Z" }));
    assert.equal(await dev.signIn("user_A"), "no_choice");
    dev.answerBar(NONE);
    assert.equal(dev.accounts.get("user_A")?.analytics, false);
    dev.signOut();
    assert.equal(await dev.signIn("user_B"), "adopted");
    assert.equal(dev.cookie()?.analytics, true);
    assert.equal(dev.writes.length, 0, "no sync write: the signed-in answer was the bar's own PUT");
  });
});
