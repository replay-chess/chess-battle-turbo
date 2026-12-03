/**
 * The P10 webhook side effects (phase-10 plan §7.5; lib/billing/webhook-p10.ts) on a real Postgres member: a Dodo
 * `payment.succeeded` after a recorded failure clears `lastPaymentFailedAt` / `Reason`, emits the success fan-out and
 * the §10.1 server event `payment_updated` (verify-1 M5: registered, never emitted); a second success (nothing to clear)
 * emits neither; with `account-v3` off for the member nothing is cleared. Only the outside parties are recorded (the
 * PostHog capture, the socket fan-out, the CDN purge). Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { cleanPlayers, makePlayer, runId, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("P10 webhook effects (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let me!: Player;

  before(async () => {
    db = new PrismaClient();
    me = await makePlayer(db, "wh", run);
  });
  after(async () => {
    await cleanPlayers(db, [me]);
    await db.$disconnect();
  });

  async function fire(type: string, flag = true) {
    const { onP10WebhookEffects } = await import("@/lib/billing/webhook-p10");
    const seen: string[] = [];
    await onP10WebhookEffects({ type, data: { payment_id: `pay_${run}`, customer: { customer_id: `cus_${run}` } } }, { status: "applied", changed: true, userId: me.id } as never, {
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

  it("payment.succeeded after a failure: cleared, fan-out, payment_updated once; a second success emits nothing", async () => {
    await db.$executeRaw(Prisma.sql`UPDATE users SET "lastPaymentFailedAt" = now() - interval '2 days', "lastPaymentFailureReason" = 'card_declined' WHERE id = ${me.id}`);
    assert.equal((await fire("payment.succeeded", false)).length, 0, "account-v3 off: nothing");
    assert.notEqual((await failure()).at, null);
    assert.deepEqual(await fire("payment.succeeded"), [`succeeded:${me.ref}`, `payment_updated:${me.ref}`]);
    assert.deepEqual(await failure(), { at: null, reason: null });
    assert.deepEqual(await fire("payment.succeeded"), [], "no failure to clear: not an update");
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

  // verify-2 C1: provider retries deliver events out of order. P4's handler and P10's effects order them by the event's
  // provider time: a failure older than the last success is not recorded and sends nothing; a success older than the
  // recorded failure leaves it.
  describe("out-of-order payment events (P4's handleDodoEvent + P10's effects, real member row)", () => {
    let m!: Player;
    before(async () => {
      m = await makePlayer(db, "wo", run);
      await db.$executeRaw(Prisma.sql`UPDATE users SET "dodoCustomerId" = ${`cus_o_${run}`}, "lastPaymentFailedAt" = NULL, "lastPaymentSucceededAt" = NULL WHERE id = ${m.id}`);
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
    async function deliver(type: "payment.failed" | "payment.succeeded", at: Date, id: string, seen: string[]) {
      const { handleDodoEvent } = await import("@/lib/billing/dodo-events");
      const { onP10WebhookEffects } = await import("@/lib/billing/webhook-p10");
      const event = {
        type,
        timestamp: at.toISOString(),
        data: { payment_id: id, customer: { customer_id: `cus_o_${run}`, email: m.email }, ...(type === "payment.failed" ? { error_code: "card_declined" } : {}) },
      } as never;
      const outcome = await handleDodoEvent(event);
      await onP10WebhookEffects(event, outcome, deps(seen));
      return outcome;
    }

    it("an older failure delivered after a newer success: not recorded, no notification", async () => {
      const seen: string[] = [];
      const t1 = new Date(Date.now() - 10 * 60_000);
      const t2 = new Date(Date.now() - 2 * 60_000);
      await deliver("payment.succeeded", t2, `pay2_${run}`, seen);
      assert.equal((await state()).succeeded?.toISOString(), t2.toISOString());
      const o = await deliver("payment.failed", t1, `pay1_${run}`, seen);
      assert.equal(o.changed, false);
      assert.equal((await state()).failed, null, "a failure older than the success that settled it must not show");
      assert.deepEqual(seen, [], "no PAYMENT_FAILED, no success fan-out (nothing was cleared)");
    });

    it("a newer failure after the success is recorded and notified; an older success delivered late leaves it", async () => {
      const seen: string[] = [];
      const t3 = new Date(Date.now() - 60_000);
      await deliver("payment.failed", t3, `pay3_${run}`, seen);
      assert.equal((await state()).failed?.toISOString(), t3.toISOString());
      assert.deepEqual(seen, [`notify:pay3_${run}`]);
      // A success from before t3 (a retry of an old delivery) must not clear the newer failure.
      await deliver("payment.succeeded", new Date(t3.getTime() - 30_000), `pay0_${run}`, seen);
      assert.equal((await state()).failed?.toISOString(), t3.toISOString());
      assert.equal(seen.length, 1);
      // The success that settles it (after t3) clears it, once.
      const t4 = new Date();
      await deliver("payment.succeeded", t4, `pay4_${run}`, seen);
      assert.deepEqual(await state(), { failed: null, succeeded: new Date(t4.toISOString()) });
      assert.deepEqual(seen.slice(1), ["succeeded", "payment_updated"]);
    });
  });
});
