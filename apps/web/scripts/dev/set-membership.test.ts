// set-membership.ts (phase-07 plan 6.6, T9): the refusals (a production app, a database that is neither the Neon dev
// endpoint nor a local Postgres, shared users, a bad status) happen before any connection; the column flips land in the
// states the viewer derives (entitled, trial, the 402 reason); the event is P4's `entitlement:changed` shape. The
// database writes, the Clerk sync rule and the signed emit run on a real Postgres in set-membership.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EntitlementChangedEvent } from "@repo/contracts/socket/user";
import { SeedGuardError } from "@repo/db/seed-guards";
import { isEntitled } from "../../lib/billing/entitlement-rules";
import { isInTrial } from "../../lib/billing/trial-rules";
import { assertSetMembershipAllowed, entitlementEvent, membershipColumns, MEMBERSHIP_STATUSES, resolveToolEnv, setMembership, type MembershipRow } from "./set-membership";

const NOW = new Date("2026-11-18T10:00:00.000Z");
const DAY = 86_400_000;
const LOCAL = "postgresql://u:p@127.0.0.1:1/none";
const DEV = "postgresql://u:p@ep-fancy-dust-b8b3dp81.c-14.us-east-1.aws.neon.tech/neondb";
const PROD = "postgresql://u:p@ep-shiny-shape-b8lvr0f5.us-east-1.aws.neon.tech/neondb";
const CATALOG = { monthly: null, yearly: null, legacy: [], fixtures: ["e2e-fixture"] };

function row(over: Partial<MembershipRow> = {}): MembershipRow {
  return {
    id: 1n,
    referenceId: "cuser00000000000000000001",
    email: "e2e-pool05+clerk_test@chessbattle.dev",
    role: "USER",
    googleId: "local_user",
    onboarded: true,
    billingCustomerId: null,
    plan: "player",
    planInterval: "month",
    subscriptionId: "e2e_persona_x",
    subscriptionStatus: "active",
    subscriptionProductId: "e2e-fixture",
    currentPeriodEnd: new Date(NOW.getTime() + 6 * DAY),
    cancelAtPeriodEnd: false,
    subscriptionUpdatedAt: new Date(NOW.getTime() - DAY),
    subscriptionSourceAt: null,
    trialStartedAt: new Date(NOW.getTime() - DAY),
    trialEndsAt: new Date(NOW.getTime() + 6 * DAY),
    membershipEndedAt: null,
    ...over,
  };
}

describe("set-membership guards (before any connection)", () => {
  it("refuses a production app, an unknown app env and an unset env in a production build", async () => {
    for (const [appEnv, nodeEnv] of [["production", "development"], ["staging", "development"], [undefined, "production"]] as const) {
      await assert.rejects(() => assertSetMembershipAllowed({ appEnv, nodeEnv, databaseUrl: LOCAL }), (e: unknown) => e instanceof SeedGuardError && /non-production app/.test(e.message), `${appEnv}/${nodeEnv}`);
    }
  });

  it("refuses a database that is neither the Neon dev endpoint nor a local Postgres (the production branch included)", async () => {
    await assert.rejects(() => assertSetMembershipAllowed({ appEnv: "dev", nodeEnv: "development", databaseUrl: PROD }), /neither the Neon dev endpoint nor a local Postgres/);
    await assert.rejects(() => assertSetMembershipAllowed({ appEnv: "test", nodeEnv: "test", databaseUrl: "postgresql://u:p@db.example.com/x" }), SeedGuardError);
    await assert.rejects(() => assertSetMembershipAllowed({ appEnv: "dev", nodeEnv: "development", databaseUrl: undefined }), /empty/);
  });

  it("accepts the dev endpoint and a local Postgres outside production", async () => {
    assert.equal(await assertSetMembershipAllowed({ appEnv: "dev", nodeEnv: "development", databaseUrl: DEV }), "ep-fancy-dust-b8b3dp81.c-14.us-east-1.aws.neon.tech");
    assert.equal(await assertSetMembershipAllowed({ appEnv: "test", nodeEnv: "production", databaseUrl: LOCAL }), "127.0.0.1");
    assert.equal(await assertSetMembershipAllowed({ appEnv: undefined, nodeEnv: "development", databaseUrl: LOCAL }), "127.0.0.1");
  });

  it("setMembership refuses before connecting: production app, production host, shared user, bad status", async () => {
    const logs: string[] = [];
    const log = (l: string) => logs.push(l);
    // 127.0.0.1:1 accepts no connection: reaching the database would fail differently than the guard does.
    await assert.rejects(() => setMembership("5", "expired", { env: { NEXT_PUBLIC_APP_ENV: "production", DIRECT_URL: LOCAL }, log }), /non-production app/);
    await assert.rejects(() => setMembership("5", "expired", { env: { NEXT_PUBLIC_APP_ENV: "dev", DIRECT_URL: PROD }, log }), /neither the Neon dev endpoint/);
    await assert.rejects(() => setMembership("A", "expired", { env: { NEXT_PUBLIC_APP_ENV: "dev", DIRECT_URL: LOCAL }, log }), /shared E2E user/);
    await assert.rejects(() => setMembership("someone@example.com", "expired", { env: { NEXT_PUBLIC_APP_ENV: "dev", DIRECT_URL: LOCAL }, log }), /not a pool user or S/);
    await assert.rejects(() => setMembership("5", "cancelled", { env: { NEXT_PUBLIC_APP_ENV: "dev", DIRECT_URL: LOCAL }, log }), /--status must be one of/);
    assert.deepEqual(logs, [], "nothing was attempted");
  });

  it("reads the shell first, then the dev env file, never anything else", () => {
    const env = resolveToolEnv({ NEXT_PUBLIC_APP_ENV: "dev", DIRECT_URL: "" }, { DIRECT_URL: DEV, NEXT_PUBLIC_APP_ENV: "production", OTHER: "x" });
    assert.equal(env.NEXT_PUBLIC_APP_ENV, "dev");
    assert.equal(env.DIRECT_URL, DEV);
    assert.equal((env as Record<string, unknown>).OTHER, undefined);
  });
});

describe("membership flips (pure)", () => {
  it("expired: a running trial ends now, access is gone, membershipEndedAt moves to now", () => {
    const c = membershipColumns("expired", row(), NOW);
    assert.equal(c.subscriptionStatus, "expired");
    assert.equal(c.plan, null);
    assert.equal(c.trialEndsAt!.getTime(), NOW.getTime());
    assert.equal(isEntitled(c, NOW), false);
    assert.equal(isInTrial(c, NOW), false);
    assert.equal(c.membershipEndedAt!.getTime(), NOW.getTime());
    assert.equal(c.subscriptionUpdatedAt!.getTime(), NOW.getTime());
  });

  it("on_hold: the failed renewal's period ended now (not entitled; 402 payment_failed)", () => {
    const c = membershipColumns("on_hold", row({ trialStartedAt: null, trialEndsAt: null }), NOW);
    assert.equal(c.subscriptionStatus, "on_hold");
    assert.equal(isEntitled(c, NOW), false);
    assert.equal(c.membershipEndedAt!.getTime(), NOW.getTime());
  });

  it("active: a paid member for 30 days (a running trial ends now); trialing keeps a running trial or starts one", () => {
    const active = membershipColumns("active", row(), NOW);
    assert.ok(isEntitled(active, NOW) && !isInTrial(active, NOW));
    assert.equal(active.currentPeriodEnd!.getTime() - NOW.getTime(), 30 * DAY);
    const keep = membershipColumns("trialing", row(), NOW);
    assert.equal(keep.trialStartedAt!.getTime(), NOW.getTime() - DAY);
    assert.ok(isEntitled(keep, NOW) && isInTrial(keep, NOW));
    const fresh = membershipColumns("trialing", row({ subscriptionStatus: "expired", trialStartedAt: null, trialEndsAt: null, subscriptionId: null }), NOW);
    assert.equal(fresh.trialStartedAt!.getTime(), NOW.getTime());
    assert.equal(fresh.trialEndsAt!.getTime() - NOW.getTime(), 7 * DAY);
    assert.equal(fresh.subscriptionId, "e2e_persona_e2e-pool05+clerk_test@chessbattle.dev");
  });

  it("membershipEndedAt never moves back and stays when access comes back", () => {
    const ended = new Date(NOW.getTime() - 3 * DAY);
    const lapsed = row({ subscriptionStatus: "expired", currentPeriodEnd: ended, trialStartedAt: null, trialEndsAt: null, membershipEndedAt: ended });
    assert.equal(membershipColumns("expired", lapsed, NOW).membershipEndedAt!.getTime(), ended.getTime(), "already ended: unchanged");
    assert.equal(membershipColumns("active", lapsed, NOW).membershipEndedAt!.getTime(), ended.getTime());
  });

  it("every status gives a valid P4 `entitlement:changed` payload; entitled only for active and trialing", () => {
    for (const status of MEMBERSHIP_STATUSES) {
      const cols = membershipColumns(status, row(), NOW);
      const ev = entitlementEvent({ ...row(), ...cols }, CATALOG, NOW, { BILLING_PAYWALL: "on" });
      assert.ok(EntitlementChangedEvent.safeParse(ev).success, status);
      assert.equal(ev.v, 1);
      assert.equal(ev.subscriptionUpdatedAt, NOW.toISOString());
      assert.equal(ev.entitlement.entitled, status === "active" || status === "trialing", status);
      assert.equal(ev.entitlement.member, status === "active" || status === "trialing", status);
    }
    assert.equal(entitlementEvent({ ...row(), ...membershipColumns("trialing", row(), NOW) }, CATALOG, NOW, {}).entitlement.state, "trial");
  });
});
