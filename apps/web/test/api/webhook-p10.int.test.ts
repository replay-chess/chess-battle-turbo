/**
 * The P10 webhook side effects (phase-10 plan §7.5; lib/billing/webhook-p10.ts) on a real Postgres member: a paid charge
 * after a recorded failure clears `lastPaymentFailedAt` / `Reason`, emits the success fan-out and the §10.1 server event
 * `payment_updated` (verify-1 M5: registered, never emitted); a second success (nothing to clear) emits neither; with
 * `account-v3` off for the member nothing is cleared. Only the outside parties are recorded (the PostHog capture, the
 * socket fan-out, the CDN purge). Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { createMemoryProvider } from "@/lib/billing/providers/memory";
import type { BillingEvent } from "@/lib/billing/providers/types";
import { orderOf, PRODUCTS, subscriptionOf } from "../helpers/billing-world";
import { cleanPlayers, makePlayer, runId, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("P10 webhook effects (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let me!: Player;
  let restoreProvider: () => void = () => {};

  before(async () => {
    db = new PrismaClient();
    me = await makePlayer(db, "wh", run);
    // The catalogue (which product ids are ours) comes from the installed provider.
    const { setBillingProviderForTests } = await import("@/lib/billing/providers");
    restoreProvider = setBillingProviderForTests(createMemoryProvider());
  });
  after(async () => {
    restoreProvider();
    await cleanPlayers(db, [me]);
    await db.$disconnect();
  });

  async function fire(flag = true) {
    const { onP10WebhookEffects } = await import("@/lib/billing/webhook-p10");
    const seen: string[] = [];
    await onP10WebhookEffects({ status: "applied", changed: true, userId: me.id, userRef: me.ref, paidAt: new Date(), customerId: `cus_${run}` }, `msg_${run}`, {
      db: db as never,
      purge: async () => undefined,
      flagOn: async () => flag,
      scheduleTrialEnding: async () => undefined,
      notifyPaymentFailed: async () => undefined,
      emitSucceeded: async (_id, ref) => void seen.push(`succeeded:${ref}`),
      paymentUpdated: async (ref) => void seen.push(`payment_updated:${ref}`),
      audit: async () => undefined,
      warn: () => undefined,
      now: () => new Date(),
    });
    return seen;
  }
  const failure = async () =>
    (await db.$queryRaw<{ at: Date | null; reason: string | null }[]>(Prisma.sql`SELECT "lastPaymentFailedAt" AS at, "lastPaymentFailureReason" AS reason FROM users WHERE id = ${me.id}`))[0]!;

  it("a paid charge after a failure: cleared, fan-out, payment_updated once; a second success emits nothing", async () => {
    await db.$executeRaw(Prisma.sql`UPDATE users SET "lastPaymentFailedAt" = now() - interval '2 days', "lastPaymentFailureReason" = 'card_declined' WHERE id = ${me.id}`);
    assert.equal((await fire(false)).length, 0, "account-v3 off: nothing");
    assert.notEqual((await failure()).at, null);
    assert.deepEqual(await fire(), [`succeeded:${me.ref}`, `payment_updated:${me.ref}`]);
    assert.deepEqual(await failure(), { at: null, reason: null });
    assert.deepEqual(await fire(), [], "no failure to clear: not an update");
  });

  it("payment_updated: the DEFAULT deps' paymentUpdated reaches the membership event sink, validated by @repo/analytics", async () => {
    const { setMembershipEventSink } = await import("@/lib/billing/membership-events.server");
    const { defaultP10WebhookDeps } = await import("@/lib/billing/webhook-p10");
    const events: [string, Record<string, unknown>, string][] = [];
    const restore = setMembershipEventSink((e, p, id) => void events.push([e, p, id]));
    try {
      // verify-2 TQ9: the wiring the route uses, not a direct call of the sink.
      await (await defaultP10WebhookDeps()).paymentUpdated(me.ref);
    } finally {
      restore();
    }
    assert.deepEqual(events.map(([e, , id]) => [e, id]), [["payment_updated", me.ref]]);
  });

  // verify-2 C1: provider retries deliver events out of order. The pipeline and P10's effects order them by the
  // provider's own time: a failure older than the last success is not recorded and sends nothing; a success older than
  // the recorded failure leaves it.
  describe("out-of-order payment events (the webhook pipeline + P10's effects, real member row)", () => {
    let m!: Player;
    const customerId = `cus_o_${run}`;
    const subscriptionId = `sub_o_${run}`;
    before(async () => {
      m = await makePlayer(db, "wo", run);
      await db.$executeRaw(Prisma.sql`UPDATE users SET "billingCustomerId" = ${customerId}, "lastPaymentFailedAt" = NULL, "lastPaymentSucceededAt" = NULL WHERE id = ${m.id}`);
      // The member's subscription, written by the compare-and-set an hour ago (older than every event below).
      const { applySubscriptionSnapshot } = await import("@/lib/billing/entitlement");
      const out = await applySubscriptionSnapshot(
        subscriptionOf({ subscriptionId, customerId, customerRef: m.ref, trial: null, currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000), providerTime: new Date(Date.now() - 3_600_000) }),
        { source: "api", userId: m.id },
        { afterApplied: () => undefined },
      );
      assert.equal(out.status, "applied");
    });
    after(async () => {
      await cleanPlayers(db, [m]);
    });
    const deps = (seen: string[]) => ({
      db: db as never,
      purge: async () => undefined,
      flagOn: async () => true,
      scheduleTrialEnding: async () => undefined,
      notifyPaymentFailed: async (_u: bigint, p: string) => void seen.push(`notify:${p}`),
      emitSucceeded: async () => void seen.push("succeeded"),
      paymentUpdated: async () => void seen.push("payment_updated"),
      audit: async () => undefined,
      warn: () => undefined,
      now: () => new Date(),
    });
    const state = async () =>
      (
        await db.$queryRaw<{ failed: Date | null; succeeded: Date | null }[]>(
          Prisma.sql`SELECT "lastPaymentFailedAt" AS failed, "lastPaymentSucceededAt" AS succeeded FROM users WHERE id = ${m.id}`,
        )
      )[0]!;
    /** A failed renewal (the subscription past due, `paymentFailed`) or a paid renewal charge, at provider time `at`. */
    async function deliver(kind: "failed" | "paid", at: Date, id: string, seen: string[]) {
      const { handleBillingEvent, defaultWebhookApplyDeps } = await import("@/lib/billing/webhook-apply");
      const { onP10WebhookEffects } = await import("@/lib/billing/webhook-p10");
      const event: BillingEvent =
        kind === "failed"
          ? {
              kind: "subscription",
              paymentFailed: true,
              snapshot: subscriptionOf({
                subscriptionId,
                customerId,
                customerRef: m.ref,
                status: "past_due",
                providerStatus: "past_due",
                trial: null,
                currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000),
                providerTime: at,
              }),
            }
          : { kind: "order", order: orderOf({ productId: PRODUCTS.monthly, customerId, customerRef: m.ref, subscriptionId, providerTime: at, createdAt: at }) };
      const outcome = await handleBillingEvent(event, await defaultWebhookApplyDeps(null, "memory"));
      await onP10WebhookEffects(outcome, id, deps(seen));
      return outcome;
    }

    it("an older failure delivered after a newer success: not recorded, no notification", async () => {
      const seen: string[] = [];
      const t1 = new Date(Date.now() - 10 * 60_000);
      const t2 = new Date(Date.now() - 2 * 60_000);
      await deliver("paid", t2, `msg2_${run}`, seen);
      assert.equal((await state()).succeeded?.toISOString(), t2.toISOString());
      const o = await deliver("failed", t1, `msg1_${run}`, seen);
      assert.ok(!o.paymentFailed, "the failure is not recorded");
      assert.equal((await state()).failed, null, "a failure older than the success that settled it must not show");
      assert.deepEqual(seen, [], "no PAYMENT_FAILED, no success fan-out (nothing was cleared)");
    });

    it("a newer failure after the success is recorded and notified; an older success delivered late leaves it", async () => {
      const seen: string[] = [];
      const t3 = new Date(Date.now() - 60_000);
      await deliver("failed", t3, `msg3_${run}`, seen);
      assert.equal((await state()).failed?.toISOString(), t3.toISOString());
      assert.deepEqual(seen, [`notify:msg3_${run}`]);
      // A success from before t3 (a retry of an old delivery) must not clear the newer failure.
      await deliver("paid", new Date(t3.getTime() - 30_000), `msg0_${run}`, seen);
      assert.equal((await state()).failed?.toISOString(), t3.toISOString());
      assert.equal(seen.length, 1);
      // The success that settles it (after t3) clears it, once.
      const t4 = new Date();
      await deliver("paid", t4, `msg4_${run}`, seen);
      assert.deepEqual(await state(), { failed: null, succeeded: new Date(t4.toISOString()) });
      assert.deepEqual(seen.slice(1), ["succeeded", "payment_updated"]);
    });
  });
});
