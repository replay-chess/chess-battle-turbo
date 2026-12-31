// fix-r28: `account_relinked` (a new Clerk user linked to an existing users row by its verified email: no insert, so
// no `account_created`), the acquisition properties and the sign-up person properties of `account_created`, and the
// `share` sign-up source.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isConsentExempt, parseEvent } from "@repo/analytics";
import type { ClerkUserRow, ClerkUserStore, NewUserInput } from "@/lib/webhooks/clerk-events";
import { handleClerkEvent } from "@/lib/webhooks/clerk-events";
import {
  accountCreatedProps,
  accountRelinkedProps,
  recordAccountCreated,
  recordAccountRelinked,
  signupPersonProps,
  type CreatedAccount,
} from "./account-created";
import { provisionUser } from "./provision-user";
import { firstTouchFromCookieValue, firstTouchFromMetadata, normaliseFirstTouch, referrerDomainOf, signupMetadata, signupSourceKind } from "./signup-source";

const clerkUser = (extra: Record<string, unknown> = {}) => ({
  id: "user_new",
  email_addresses: [{ id: "em_1", email_address: "member@example.test", verification: { status: "verified" } }],
  primary_email_address_id: "em_1",
  first_name: "New",
  last_name: "Player",
  image_url: null,
  external_accounts: [{ provider: "oauth_google" }],
  ...extra,
});

function store(rows: ClerkUserRow[]) {
  const s: ClerkUserStore = {
    findByGoogleId: async (g) => rows.find((r) => r.googleId === g) ?? null,
    findByEmail: async (e) => rows.find((r) => r.email === e) ?? null,
    async create(input: NewUserInput) {
      const row = { id: 50n, referenceId: "cref50", ...input, isActive: true };
      rows.push(row);
      return row;
    },
    update: async (id, data) => void Object.assign(rows.find((r) => r.id === id)!, data),
    deactivate: async () => null,
    warn: () => undefined,
  };
  return s;
}
const oldRow = (): ClerkUserRow => ({ id: 1n, referenceId: "cref1", googleId: "user_old", email: "member@example.test", name: "Old", profilePictureUrl: null, isActive: false });

describe("account_relinked (fix-r28)", () => {
  it("the webhook's relink is marked; a plain create or a no-op is not", async () => {
    const relinked = await handleClerkEvent({ type: "user.created", data: clerkUser() } as never, store([oldRow()]));
    assert.deepEqual([relinked.status, relinked.relinked, relinked.userRef, relinked.claims], ["applied", true, "cref1", "sync"]);
    const created = await handleClerkEvent({ type: "user.created", data: clerkUser() } as never, store([]));
    assert.deepEqual([created.claims, created.relinked], ["new", undefined]);
    const same = await handleClerkEvent({ type: "user.created", data: clerkUser() } as never, store([{ ...oldRow(), googleId: "user_new" }]));
    assert.equal(same.relinked, undefined);
  });

  it("provisionUser: a relink calls onRelinked once with the row's ref and the Clerk user; a create does not", async () => {
    const calls: Pick<CreatedAccount, "userRef" | "user">[] = [];
    const created: CreatedAccount[] = [];
    const user = clerkUser({ unsafe_metadata: { signupSource: "pricing", v: 1 } });
    const s = store([oldRow()]);
    const out = await provisionUser("user_new", {
      store: s,
      findByGoogleId: (id) => s.findByGoogleId(id),
      loadClerkUser: async () => user as never,
      onCreated: (c) => void created.push(c),
      onRelinked: (r) => void calls.push(r),
    });
    assert.deepEqual(out, { status: "ok", userId: 1n, userRef: "cref1", created: false, relinked: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.userRef, "cref1");
    assert.equal(created.length, 0, "a relink is not a new account");

    const fresh = store([]);
    await provisionUser("user_new", {
      store: fresh,
      findByGoogleId: (id) => fresh.findByGoogleId(id),
      loadClerkUser: async () => user as never,
      onCreated: (c) => void created.push(c),
      onRelinked: (r) => void calls.push(r),
    });
    assert.deepEqual([created.length, calls.length], [1, 1]);
  });

  it("the event: method and source only, under the row's ref; valid, consent-exempt; never throws", async () => {
    const events: unknown[][] = [];
    const user = clerkUser({ unsafe_metadata: { signupSource: "share", v: 1, ft: { utm_source: "reddit" } } });
    await recordAccountRelinked({ userRef: "cref1", user }, { capture: async (...a) => void events.push(a) });
    assert.deepEqual(events, [["account_relinked", { method: "google", signup_source: "share" }, "cref1"]]);
    assert.deepEqual(accountRelinkedProps(user), { method: "google", signup_source: "share" });
    assert.equal(parseEvent("account_relinked", events[0]![1] as Record<string, unknown>).ok, true);
    assert.ok(isConsentExempt("account_relinked"));
    await recordAccountRelinked({ userRef: "cref1", user }, {
      capture: async () => {
        throw new Error("posthog down");
      },
    });
  });
});

describe("account_created acquisition and person properties (fix-r28)", () => {
  it("first-touch values from unsafeMetadata.ft ride on the event; the person gets signup_date / method / source once", async () => {
    const events: unknown[][] = [];
    const user = clerkUser({
      unsafe_metadata: { signupSource: "landing_hero", planIntent: "yearly", v: 1, ft: { utm_source: "Reddit", utm_medium: "social", utm_campaign: "launch-2027", referrer_domain: "old.reddit.com" } },
    });
    await recordAccountCreated({ userId: 7n, userRef: "cref7", user }, { writeSignupSource: async () => undefined, capture: async (...a) => void events.push(a) });
    const [name, props, ref, person] = events[0]!;
    assert.equal(name, "account_created");
    assert.equal(ref, "cref7");
    assert.deepEqual(props, { method: "google", signup_source: "landing_hero", utm_source: "reddit", utm_medium: "social", utm_campaign: "launch-2027", referrer_domain: "old.reddit.com" });
    assert.equal(parseEvent("account_created", props as Record<string, unknown>).ok, true);
    const setOnce = (person as { setOnce: Record<string, string> }).setOnce;
    assert.deepEqual(Object.keys(setOnce).sort(), ["signup_date", "signup_method", "signup_source"]);
    assert.match(setOnce.signup_date!, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual([setOnce.signup_method, setOnce.signup_source], ["google", "landing_hero"]);
    assert.deepEqual(signupPersonProps({ method: "password", signup_source: "none" }, new Date("2027-01-05T23:59:59Z")), {
      setOnce: { signup_date: "2027-01-05", signup_method: "password", signup_source: "none" },
    });
  });

  it("browser-writable metadata is checked again: junk, text, emails and paths never reach the event", () => {
    const user = clerkUser({
      unsafe_metadata: { signupSource: "<script>", ft: { utm_source: "a b c", utm_campaign: "someone@example.com", utm_medium: "x".repeat(80), referrer_domain: "https://evil.example/path?q=1", extra: "kept out" } },
    });
    assert.deepEqual(accountCreatedProps(user), { method: "google", signup_source: "none" });
    assert.deepEqual(accountCreatedProps(clerkUser()), { method: "google", signup_source: "none" });
    assert.deepEqual(firstTouchFromMetadata({ ft: "nope" }), {});
    assert.deepEqual(firstTouchFromMetadata(null), {});
  });

  it("the rc_ft cookie value → first-touch values (the path is never used)", () => {
    assert.deepEqual(firstTouchFromCookieValue("utm_source=news&utm_campaign=jan&ref=www.google.com&path=%2Fblog%2Fx"), { utm_source: "news", utm_campaign: "jan", referrer_domain: "www.google.com" });
    assert.deepEqual(firstTouchFromCookieValue("path=%2F"), {});
    assert.deepEqual(firstTouchFromCookieValue(""), {});
    assert.deepEqual(firstTouchFromCookieValue(null), {});
    assert.deepEqual(normaliseFirstTouch({ utm_source: " NewsLetter ", referrer_domain: "T.CO" }), { utm_source: "newsletter", referrer_domain: "t.co" });
    assert.equal(referrerDomainOf("192.168.0.1"), undefined);
    assert.equal(referrerDomainOf("localhost"), undefined);
  });

  it("sign-up metadata: `ft` only when there is something; `share` is a source of its own", () => {
    assert.deepEqual(signupMetadata("share", "monthly"), { signupSource: "share", planIntent: "monthly", v: 1 });
    assert.deepEqual(signupMetadata("pricing", null, {}), { signupSource: "pricing", planIntent: null, v: 1 });
    assert.deepEqual(signupMetadata("nav", null, { utm_source: "x", referrer_domain: "bad host" }), { signupSource: "nav", planIntent: null, v: 1, ft: { utm_source: "x" } });
    assert.equal(signupSourceKind("share"), "share");
    assert.equal(parseEvent("account_created", { method: "password", signup_source: "share" }).ok, true);
  });
});
