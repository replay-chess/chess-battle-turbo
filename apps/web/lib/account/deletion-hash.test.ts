// Phase-10 plan §12.1 `deletion-hash.test.ts` (consistency 10.2): the deletion's `emailHash` is exactly P4's
// `trialLedgerEmailHash(email)` for every address shape P4 normalises (Gmail dots, `+tag`, googlemail.com, case,
// spaces), so a deleted member can never take a second trial. Plus the outbox's other pure pieces: the peppered ref
// hash, the deletion id shape, the Clerk-delete guard (never a real Clerk delete off a Vercel dev/production
// deployment) and the P11 Settings adapter swap.
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, describe, it } from "node:test";
import { Ref } from "@repo/contracts/http/common";
import { recordedHashes, trialLedgerEmailHash } from "@/lib/billing/trial-ledger";
import { goBackHref } from "@/lib/billing/pricing-state";
import { PAGELESS_SETTINGS, SETTINGS_ACCOUNT, pagelessSettings, settingsAccountFor } from "@/lib/p11/settings-adapter";

const PEPPER = "p".repeat(40);

// The service is server-only: loaded after the stub registered (static imports would resolve before it).
let svc!: typeof import("@/lib/services/account-deletion");
before(async () => {
  svc = await import("@/lib/services/account-deletion");
});
const userRefHash = (ref: string, pepper: string) => svc.userRefHash(ref, pepper);
const newDeletionId = (now: Date) => svc.newDeletionId(now);
const realClerkDeletesAllowed = (env: Record<string, string>) => svc.realClerkDeletesAllowed(env);

describe("deletion hashes (phase-10 §12.1)", () => {
  const emails = [
    "Rohit.P@Gmail.com",
    "rohitp@gmail.com",
    "r.o.h.i.t.p+chess@gmail.com",
    "rohitp@googlemail.com",
    "  ROHITP@GMAIL.COM ",
    "anna+replay@fastmail.com",
    "Anna@FastMail.com",
    "first.last@example.org",
    "x@y.io",
    "no-at-sign",
  ];

  it("the deletion's emailHash equals trialLedgerEmailHash for 10 fixture addresses", () => {
    for (const e of emails) assert.equal(recordedHashes(e, [], PEPPER).emailHash, trialLedgerEmailHash(e, PEPPER), e);
  });

  it("the Gmail variants collapse to one ledger key (one trial per person)", () => {
    const keys = new Set(emails.slice(0, 5).map((e) => recordedHashes(e, [], PEPPER).emailHash));
    assert.equal(keys.size, 1);
  });

  it("userRefHash = sha256hex(pepper + \\n + u: + ref), 64 hex", () => {
    const ref = "cabcdefghijklmnopqrstuvwx";
    assert.equal(userRefHash(ref, PEPPER), createHash("sha256").update(`${PEPPER}\nu:${ref}`).digest("hex"));
    assert.match(userRefHash(ref, PEPPER), /^[0-9a-f]{64}$/);
    assert.notEqual(userRefHash(ref, PEPPER), userRefHash(ref, "q".repeat(40)));
  });

  it("deletion ids are Refs and distinct", () => {
    const now = new Date("2026-12-02T10:00:00Z");
    const ids = new Set(Array.from({ length: 50 }, () => newDeletionId(now)));
    assert.equal(ids.size, 50);
    for (const id of ids) assert.ok(Ref.safeParse(id).success, id);
  });
});

describe("the Clerk delete guard", () => {
  it("only a Vercel deployment of dev or production deletes for real", () => {
    assert.equal(realClerkDeletesAllowed({ VERCEL: "1", NEXT_PUBLIC_APP_ENV: "production" }), true);
    assert.equal(realClerkDeletesAllowed({ VERCEL: "1", NEXT_PUBLIC_APP_ENV: "dev" }), true);
    assert.equal(realClerkDeletesAllowed({ VERCEL: "1", NEXT_PUBLIC_APP_ENV: "test" }), false);
    assert.equal(realClerkDeletesAllowed({ NEXT_PUBLIC_APP_ENV: "dev" }), false, "a local next dev with APP_ENV dev");
    assert.equal(realClerkDeletesAllowed({ NEXT_PUBLIC_APP_ENV: "production" }), false, "a local production build");
    assert.equal(realClerkDeletesAllowed({}), false);
  });
});

describe("P11 settings adapter swap (P10-WP5)", () => {
  it("Settings · Account and the hub exist exactly with account-v3 on", () => {
    assert.deepEqual(settingsAccountFor(true), { available: true, href: "/settings/account" });
    assert.deepEqual(SETTINGS_ACCOUNT, { available: false, href: "/settings/account" });
    assert.equal(pagelessSettings(true).size, 0);
    assert.deepEqual([...PAGELESS_SETTINGS], ["/settings"]);
    assert.equal(goBackHref("/settings/account", { accountV3: true }), "/settings");
    assert.equal(goBackHref("/settings/account"), "/");
  });
});
