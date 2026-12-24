/**
 * Phase-04 BIL-1 / BIL-2 / WH-1 contract (plan 7.5, 8.4, 8.5, 12.3) against a real Postgres after `prisma migrate
 * deploy`, through the route handlers with route()'s seams, the in-memory billing provider (installed as THE provider)
 * and recording fakes for the socket emit and PostHog:
 *
 * - checkout: 200 CheckoutData with the trial for an eligible user; none for a ledger hit on the email or on a
 *   verified handle; still offered for an unverified-handle hit; pendingCheckout* / trialOfferedAt recorded;
 *   onboardingStep advanced (monotonically) only for `source: onboarding`; the return URL per source; the
 *   Idempotency-Key replays (`Idempotent-Replayed: true`, one provider session) and is required; entitled → 409;
 *   a provider failure → 502 with nothing recorded and the key released for a retry;
 * - activation: entitled → active + `rc_act` (verifies for this user only); a recorded failure → failed; the provider
 *   self-heal by `checkout_id` → active, the row written through the CAS and the fan-out queued in after(); another
 *   member's checkout → not_found with nothing written; a made-up checkout_id → not_found with no provider call and
 *   nothing spent from the global provider budget (tester F2); GET purity (a pending poll writes nothing);
 * - webhook: a failed checkout records the failure (newest only, by our reference) and emits `entitlement:changed
 *   {paymentFailed}`; the duplicate-trial guard cancels the second trial at the provider, keeps the first subscription
 *   and writes the audit row.
 *
 * Skipped unless TEST_DATABASE_URL is set (a throwaway local Postgres; never Neon).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { ActivationData, CheckoutData } from "@repo/contracts/http/billing";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { EntitlementChangedEvent } from "@repo/contracts/socket/user";
import type { BillingEvent, CheckoutInput } from "@/lib/billing/providers/types";
import {
  billingWorld,
  installFakes,
  makeFakes,
  primeEnv,
  PRODUCTS,
  signedDelivery,
  subscriptionOf,
  TEST_URL,
  type Handlers,
} from "../helpers/billing-world";
import { jsonOf } from "../helpers/route-harness";

primeEnv();

describe("P4 billing routes: contract (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = billingWorld();
  const fakes = makeFakes();
  let restore: () => void = () => {};
  let CHECKOUT!: Handlers;
  let ACTIVATION!: Handlers;
  let WEBHOOK!: Handlers;
  let ledger!: typeof import("@/lib/billing/trial-ledger");
  let claim!: typeof import("@/lib/onboarding/claim-cookie");

  before(async () => {
    restore = await installFakes(fakes);
    CHECKOUT = (await import("@/app/api/checkout/route")) as Handlers;
    ACTIVATION = (await import("@/app/api/billing/activation/route")) as Handlers;
    WEBHOOK = (await import("@/app/api/webhook/billing/route")) as Handlers;
    ledger = await import("@/lib/billing/trial-ledger");
    claim = await import("@/lib/onboarding/claim-cookie");
  });
  beforeEach(() => fakes.reset());
  after(async () => {
    restore();
    await w.teardown();
  });

  /** The input of the `i`-th checkout session the provider was asked for since the last reset. */
  const session = (i: number) => fakes.calls("createCheckout")[i]![0] as CheckoutInput;

  /** A checkout the provider holds, paid by `customerRef`'s customer (the hosted page the buyer completed). */
  async function paidCheckout(customerRef: string, email: string, trial: boolean): Promise<string> {
    // The provider stamps each change a second after the last one: paid a few minutes ago, so the trial has started.
    fakes.provider.clock.now = new Date(Date.now() - 5 * 60_000);
    const { sessionId } = await fakes.provider.createCheckout({
      productKey: "monthly",
      productId: PRODUCTS.monthly,
      customerRef,
      customerId: null,
      email,
      name: null,
      metadata: { userRef: customerRef, plan: "monthly" },
      trial,
      successUrl: "http://localhost:3000/checkout/activating",
      returnUrl: "http://localhost:3000/pricing",
      theme: "system",
    });
    fakes.provider.pay(sessionId);
    fakes.provider.state.calls.length = 0;
    return sessionId;
  }

  const checkout = (viewer: ReturnType<typeof w.viewerOf>, body: unknown, key: string | null = randomUUID()) =>
    w.call(CHECKOUT.POST!, viewer, { method: "POST", path: "/api/checkout", body, headers: key ? { "idempotency-key": key } : {} });

  async function userRow(id: bigint) {
    const rows = await w.db.$queryRawUnsafe<
      {
        pendingCheckoutSessionId: string | null;
        pendingCheckoutPlan: string | null;
        pendingCheckoutAt: Date | null;
        lastCheckoutSource: string | null;
        trialOfferedAt: Date | null;
        onboardingStep: string;
        subscriptionStatus: string | null;
        subscriptionId: string | null;
        lastPaymentFailedAt: Date | null;
        lastPaymentFailureReason: string | null;
        updatedAt: Date;
      }[]
    >(
      `SELECT "pendingCheckoutSessionId", "pendingCheckoutPlan", "pendingCheckoutAt", "lastCheckoutSource", "trialOfferedAt",
              "onboardingStep"::text AS "onboardingStep", "subscriptionStatus", "subscriptionId", "lastPaymentFailedAt",
              "lastPaymentFailureReason", "updatedAt"
         FROM users WHERE id = $1`,
      id,
    );
    return rows[0]!;
  }

  async function errorOf(res: Response, status: number, code: string) {
    assert.equal(res.status, status, await res.clone().text());
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const body = ErrorEnvelope.parse(await jsonOf(res));
    assert.equal(body.error.code, code);
    return body.error;
  }

  describe("POST /api/checkout", () => {
    it("an eligible user: 200 CheckoutData with the trial; the row records the pending checkout; pricing leaves the step alone", async () => {
      const u = await w.makeUser();
      const { res } = await checkout(w.viewerOf(u), { plan: "monthly", source: "pricing", returnPath: "/review/cabc" });
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      const data = ok(CheckoutData).parse(await res.json()).data;
      assert.equal(data.trial, true);
      assert.equal(data.priceCents, 500);
      assert.equal(data.interval, "month");
      assert.ok(data.chargeDate);
      const s = session(0);
      assert.deepEqual({ email: s.email, name: s.name }, { email: u.email, name: u.name }, "the email and name come from the users row");
      assert.equal(s.customerRef, u.ref, "our reference is the provider customer's external id");
      assert.equal(s.productId, PRODUCTS.monthly);
      assert.equal(s.trial, true);
      const ret = new URL(s.successUrl);
      assert.equal(ret.pathname, "/checkout/activating");
      assert.equal(ret.searchParams.get("redirect_url"), "/review/cabc");
      const r = await userRow(u.id);
      assert.equal(r.pendingCheckoutSessionId, data.sessionId);
      assert.equal(r.pendingCheckoutPlan, "monthly");
      assert.equal(r.lastCheckoutSource, "pricing");
      assert.ok(r.pendingCheckoutAt && r.trialOfferedAt);
      assert.equal(r.trialOfferedAt!.getTime(), r.pendingCheckoutAt!.getTime());
      assert.equal(r.onboardingStep, "WELCOME");
    });

    it("source onboarding moves the step to ACTIVATING (monotonic: DONE stays DONE) and returns to /onboarding/activating", async () => {
      const atPlan = await w.makeUser({ onboardingStep: "PLAN" });
      const { res } = await checkout(w.viewerOf(atPlan), { plan: "yearly", source: "onboarding" });
      assert.equal(res.status, 200);
      assert.equal((await userRow(atPlan.id)).onboardingStep, "ACTIVATING");
      assert.equal(new URL(session(0).successUrl).pathname, "/onboarding/activating");
      const done = await w.makeUser({ onboardingStep: "DONE" });
      assert.equal((await checkout(w.viewerOf(done), { plan: "monthly", source: "onboarding" })).res.status, 200);
      assert.equal((await userRow(done.id)).onboardingStep, "DONE");
    });

    it("a ledger hit on the normalised email: no trial, the fraud signal is sent after the response", async () => {
      const tag = randomUUID().slice(0, 6);
      const u = await w.makeUser({ email: `kas.parov.${tag}@gmail.com` });
      // The first trial was taken as kasparov<tag>+old@googlemail.com: the same person after normalisation.
      await w.db.$executeRawUnsafe(`INSERT INTO trial_ledger ("emailHash") VALUES ($1)`, ledger.trialLedgerEmailHash(`kasparov${tag}+old@googlemail.com`));
      const { res, recorded } = await checkout(w.viewerOf(u), { plan: "monthly", source: "pricing" });
      const data = ok(CheckoutData).parse(await res.json()).data;
      assert.deepEqual([data.trial, data.chargeDate], [false, null]);
      assert.equal(session(0).trial, false);
      assert.equal((await userRow(u.id)).trialOfferedAt, null);
      await w.runAfter(recorded);
      assert.deepEqual(fakes.events.map((e) => [e.event, e.props.kind, e.who]), [["trial_ledger_hit", "email", u.ref]]);
    });

    it("a verified handle in the ledger denies the trial; an unverified one does not (D4-10)", async () => {
      const handle = `owl${randomUUID().slice(0, 6)}`;
      await w.db.$executeRawUnsafe(
        `INSERT INTO trial_ledger ("emailHash", "handleHashes") VALUES ($1, $2::text[])`,
        ledger.trialLedgerEmailHash(`someone-else-${handle}@example.test`),
        [ledger.handleHash("lichess", handle, true), ledger.handleHash("chesscom", handle, false)],
      );
      const verified = await w.makeUser();
      await w.linkAccount(verified.id, "LICHESS", handle, true);
      assert.equal(ok(CheckoutData).parse(await (await checkout(w.viewerOf(verified), { plan: "monthly", source: "pricing" })).res.json()).data.trial, false);
      const unverified = await w.makeUser();
      await w.linkAccount(unverified.id, "CHESSCOM", handle, false);
      assert.equal(ok(CheckoutData).parse(await (await checkout(w.viewerOf(unverified), { plan: "monthly", source: "pricing" })).res.json()).data.trial, true);
    });

    it("the Idempotency-Key replays the same session (one provider call) and is required", async () => {
      const u = await w.makeUser();
      const key = randomUUID();
      const first = await checkout(w.viewerOf(u), { plan: "monthly", source: "pricing" }, key);
      const again = await checkout(w.viewerOf(u), { plan: "monthly", source: "pricing" }, key);
      assert.equal(again.res.status, 200);
      assert.equal(again.res.headers.get("idempotent-replayed"), "true");
      assert.deepEqual(ok(CheckoutData).parse(await again.res.json()).data, ok(CheckoutData).parse(await first.res.json()).data);
      assert.equal(fakes.calls("createCheckout").length, 1);
      await errorOf((await checkout(w.viewerOf(u), { plan: "yearly", source: "pricing" }, key)).res, 422, "idempotency_key_reused");
      await errorOf((await checkout(w.viewerOf(u), { plan: "monthly", source: "pricing" }, null)).res, 400, "validation_failed");
    });

    it("an entitled viewer → 409 already_subscribed; a provider failure → 502 with nothing recorded and the key free to retry", async () => {
      const member = await w.makeUser();
      await errorOf((await checkout(w.viewerOf(member, true), { plan: "monthly", source: "pricing" })).res, 409, "already_subscribed");
      const u = await w.makeUser();
      const key = randomUUID();
      fakes.provider.failNext("createCheckout", "unavailable");
      const failed = await errorOf((await checkout(w.viewerOf(u), { plan: "monthly", source: "pricing" }, key)).res, 502, "upstream_unavailable");
      assert.deepEqual(failed.details, { provider: "billing", kind: "error" });
      assert.ok(!JSON.stringify(failed).includes("createCheckout failed"), "never the raw provider message");
      assert.equal((await userRow(u.id)).pendingCheckoutSessionId, null);
      assert.equal((await checkout(w.viewerOf(u), { plan: "monthly", source: "pricing" }, key)).res.status, 200, "a 5xx releases the key");
    });
  });

  describe("GET /api/billing/activation", () => {
    // The real clock: the pending checkouts below are written with the database's now().
    const activation = (viewer: ReturnType<typeof w.viewerOf>, query = "") =>
      w.call(ACTIVATION.GET!, viewer, { path: `/api/billing/activation${query}`, now: Date.now() });

    it("entitled → active and the 120 s rc_act cookie, valid for this Clerk user only", async () => {
      const u = await w.makeUser();
      const { res, recorded } = await activation(w.viewerOf(u, true));
      assert.equal(res.status, 200);
      assert.equal(ok(ActivationData).parse(await res.json()).data.state, "active");
      const cookie = res.headers.get("set-cookie") ?? "";
      assert.match(cookie, /^rc_act=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; Path=\/; Max-Age=120; HttpOnly; SameSite=Lax/);
      const value = cookie.split(";")[0]!.slice("rc_act=".length);
      const secret = claim.claimCookieSecret(process.env);
      assert.equal(await claim.verifyClaimCookie("act", value, u.googleId, Date.now(), secret), true);
      assert.equal(await claim.verifyClaimCookie("act", value, "user_someone_else", Date.now(), secret), false);
      assert.equal(await claim.verifyClaimCookie("onb", value, u.googleId, Date.now(), secret), false);
      assert.equal(await claim.verifyClaimCookie("act", value, u.googleId, Date.now() + 121_000, secret), false, "120 s only");
      await w.runAfter(recorded);
      assert.deepEqual(recorded.claimsSyncs, [u.id], "an active answer syncs the claims (FIX-1)");
    });

    it("a recorded failure after the checkout → failed {declined}; no cookie", async () => {
      const u = await w.makeUser();
      await w.db.$executeRawUnsafe(
        `UPDATE users SET "pendingCheckoutSessionId" = 'cks_x', "pendingCheckoutPlan" = 'monthly', "pendingCheckoutAt" = (now() AT TIME ZONE 'UTC') - interval '20 seconds',
                          "lastPaymentFailedAt" = (now() AT TIME ZONE 'UTC') - interval '5 seconds' WHERE id = $1`,
        u.id,
      );
      const { res, recorded } = await activation(w.viewerOf(u));
      const data = ok(ActivationData).parse(await res.json()).data;
      assert.deepEqual([data.state, data.reason], ["failed", "declined"]);
      assert.equal(res.headers.get("set-cookie"), null);
      assert.equal(recorded.afterTasks.length, 0, "no claims sync for a failure");
    });

    it("GET purity: a pending poll (before the 6 s provider window) writes nothing", async () => {
      const u = await w.makeUser();
      await w.db.$executeRawUnsafe(
        `UPDATE users SET "pendingCheckoutSessionId" = 'cks_y', "pendingCheckoutPlan" = 'monthly', "pendingCheckoutAt" = (now() AT TIME ZONE 'UTC') WHERE id = $1`,
        u.id,
      );
      const before = await userRow(u.id);
      const { res, recorded } = await activation(w.viewerOf(u), "?checkout_id=cks_y");
      assert.equal(ok(ActivationData).parse(await res.json()).data.state, "pending");
      assert.deepEqual(await userRow(u.id), before);
      assert.equal(fakes.provider.state.calls.length, 0, "the provider is not asked");
      assert.equal(recorded.afterTasks.length, 0);
    });

    it("self-heal: the viewer's paid checkout (checkout_id) is applied through the CAS → active + rc_act, and the fan-out is queued", async () => {
      const u = await w.makeUser();
      const sessionId = await paidCheckout(u.ref, u.email, true);
      await w.db.$executeRawUnsafe(
        `UPDATE users SET "pendingCheckoutSessionId" = $2, "pendingCheckoutPlan" = 'monthly', "pendingCheckoutAt" = (now() AT TIME ZONE 'UTC') - interval '10 seconds',
                          "trialOfferedAt" = (now() AT TIME ZONE 'UTC') - interval '10 seconds' WHERE id = $1`,
        u.id,
        sessionId,
      );
      const subscriptionId = [...fakes.provider.state.subscriptions.values()].find((s) => s.customerRef === u.ref)!.subscriptionId;
      const { res, recorded } = await activation(w.viewerOf(u), `?checkout_id=${sessionId}`);
      const data = ok(ActivationData).parse(await res.json()).data;
      assert.equal(data.state, "active");
      assert.equal(data.entitlement.entitled, true);
      assert.equal(data.entitlement.trial.active, true);
      assert.ok(res.headers.get("set-cookie")?.startsWith("rc_act="));
      const r = await userRow(u.id);
      assert.deepEqual([r.subscriptionId, r.subscriptionStatus], [subscriptionId, "active"]);
      // The CAS's post-apply hook queued the fan-out: running it emits entitlement:changed and clears the pending checkout.
      await w.runAfter(recorded);
      const emit = fakes.emits.find((e) => e.event === "entitlement:changed");
      assert.ok(emit, "entitlement:changed emitted");
      assert.deepEqual(emit.targets, [{ userRef: u.ref }]);
      assert.ok(EntitlementChangedEvent.safeParse(emit.data).success);
      assert.equal((await userRow(u.id)).pendingCheckoutSessionId, null);
      // regression: activation-claims-sync (FIX-1): the self-heal syncs the Clerk claims like /api/billing/refresh, so
      // a late or lost webhook cannot leave md.entitled=false behind it.
      assert.deepEqual(recorded.claimsSyncs, [u.id]);
    });

    it("another member's checkout (its customer's reference is not the viewer's) is not_found and writes nothing", async () => {
      const u = await w.makeUser();
      const stranger = await w.makeUser();
      const foreign = await paidCheckout(stranger.ref, stranger.email, false);
      await w.db.$executeRawUnsafe(
        `UPDATE users SET "pendingCheckoutSessionId" = 'chk_f', "pendingCheckoutPlan" = 'monthly', "pendingCheckoutAt" = (now() AT TIME ZONE 'UTC') - interval '10 seconds' WHERE id = $1`,
        u.id,
      );
      const before = await userRow(u.id);
      const { res, recorded } = await activation(w.viewerOf(u), `?checkout_id=${foreign}&force=1`);
      assert.equal(ok(ActivationData).parse(await res.json()).data.state, "not_found");
      assert.deepEqual(await userRow(u.id), before);
      assert.equal(recorded.afterTasks.length, 0);
      assert.deepEqual(fakes.provider.state.calls, [], "not the row's own checkout: not even the checkout is read (M4)");
      // The row's own pending checkout, but the stranger's at the provider (it was recorded by hand here): read, refused.
      await w.db.$executeRawUnsafe(`UPDATE users SET "pendingCheckoutSessionId" = $2 WHERE id = $1`, u.id, foreign);
      const own = await activation(w.viewerOf(u), `?checkout_id=${foreign}&force=1`);
      assert.equal(ok(ActivationData).parse(await own.res.json()).data.state, "not_found");
      assert.deepEqual(fakes.calls("retrieveSubscription"), [], "nothing of the stranger's is read past the checkout");
      assert.equal((await userRow(u.id)).subscriptionId, null);
    });

    it("tester F2 (975dac41): a made-up checkout_id is not_found — no plan, no provider call, nothing spent from the global provider budget", async () => {
      const { PROVIDER_CALL_BUDGET } = await import("@repo/contracts/http/billing");
      const { globalKey } = await import("@/lib/rate-limit-db");
      const key = globalKey(PROVIDER_CALL_BUDGET.bucket);
      const spent = async () =>
        Number((await w.db.$queryRawUnsafe<{ count: number }[]>(`SELECT "count" FROM rate_limit_buckets WHERE "key" = $1`, key))[0]?.count ?? 0);
      // Member A's row: an abandoned lifetime checkout older than the 6 s provider window.
      const u = await w.makeUser();
      const sessionId = await paidCheckout(u.ref, u.email, false);
      await w.db.$executeRawUnsafe(
        `UPDATE users SET "pendingCheckoutSessionId" = $2, "pendingCheckoutPlan" = 'lifetime', "pendingCheckoutAt" = (now() AT TIME ZONE 'UTC') - interval '10 minutes' WHERE id = $1`,
        u.id,
        sessionId,
      );
      const before = await userRow(u.id);
      // The bucket belongs to the whole database, and other suites run beside this one (store-billing.int ends web
      // subscriptions through it): one quiet pass out of a few proves that these requests spend nothing.
      let spentHere = 1;
      for (let pass = 0; pass < 5 && spentHere !== 0; pass++) {
        const budget = await spent();
        for (const query of ["?checkout_id=bogus123", "?checkout_id=bogus123&force=1"]) {
          const { res, recorded } = await activation(w.viewerOf(u, true), query);
          assert.equal(res.status, 200, query);
          const data = ok(ActivationData).parse(await res.json()).data;
          assert.deepEqual([data.state, data.reason, data.plan, data.reference, data.waitedMs], ["not_found", null, null, null, 0], query);
          assert.equal(res.headers.get("set-cookie"), null);
          assert.equal(recorded.afterTasks.length, 0);
        }
        spentHere = (await spent()) - budget;
      }
      assert.deepEqual(fakes.provider.state.calls, [], "zero provider calls");
      assert.equal(spentHere, 0, "nothing spent from the global provider-call budget");
      const budget = await spent();
      assert.deepEqual(await userRow(u.id), before, "nothing written");
      // The row's own pending checkout still goes through the budget: one lookup spends from it.
      const own = await activation(w.viewerOf(u), `?checkout_id=${sessionId}&force=1`);
      assert.equal(own.res.status, 200, await own.res.clone().text());
      assert.ok(fakes.provider.state.calls.length > 0, "the row's own checkout is looked up");
      assert.ok((await spent()) > budget, "and spends from the global budget");
    });
  });

  describe("POST /api/webhook/billing (phase-4 additions)", () => {
    const deliver = (type: string, event: BillingEvent, opts: { id?: string; at?: Date } = {}) => {
      const signed = signedDelivery(fakes.provider, type, event, opts);
      return w.call(WEBHOOK.POST!, null, { method: "POST", path: "/api/webhook/billing", headers: signed.headers, body: signed.body, now: Date.now() });
    };
    const failedCheckout = (customerRef: string, at: Date): BillingEvent => ({
      kind: "checkout",
      checkout: { sessionId: `chk_${randomUUID()}`, state: "failed", customerId: null, customerRef, productId: PRODUCTS.monthly, metadata: {}, subscriptionId: null, orderId: null, providerTime: at },
    });

    it("a failed checkout: the newest failure is recorded by our reference and entitlement:changed {paymentFailed} is emitted", async () => {
      const u = await w.makeUser();
      const at = new Date(Date.now() - 1_000);
      const { res, recorded } = await deliver("checkout.updated", failedCheckout(u.ref, at));
      assert.equal(res.status, 200, await res.clone().text());
      const r = await userRow(u.id);
      assert.equal(r.lastPaymentFailedAt?.toISOString(), at.toISOString(), "the provider's time, not the receipt time");
      assert.equal(r.lastPaymentFailureReason, "checkout_failed");
      await w.runAfter(recorded);
      const emit = fakes.emits.find((e) => e.event === "entitlement:changed");
      assert.ok(emit);
      assert.equal(emit.data.paymentFailed, true);
      // An older failure delivered late does not move the stored time.
      await deliver("checkout.updated", failedCheckout(u.ref, new Date(at.getTime() - 60_000)));
      assert.equal((await userRow(u.id)).lastPaymentFailedAt?.getTime(), r.lastPaymentFailedAt?.getTime());
    });

    it("duplicate trial: a second live trial is cancelled at the provider, the first subscription kept, the audit row written", async () => {
      const u = await w.makeUser();
      const first = subscriptionOf({ customerRef: u.ref });
      assert.equal((await deliver("subscription.created", { kind: "subscription", snapshot: first, paymentFailed: false })).res.status, 200);
      const second = subscriptionOf({ customerRef: u.ref, customerId: first.customerId });
      fakes.provider.state.subscriptions.set(second.subscriptionId, second);
      const { res } = await deliver("subscription.created", { kind: "subscription", snapshot: second, paymentFailed: false });
      assert.equal(res.status, 200);
      assert.deepEqual(fakes.calls("scheduleCancel").map((a) => a[0]), [second.subscriptionId]);
      assert.equal((await userRow(u.id)).subscriptionId, first.subscriptionId);
      const audit = await w.db.$queryRawUnsafe<{ action: string; targetId: string }[]>(
        `SELECT action, "targetId" FROM audit_logs WHERE "actorUserId" = $1 AND action = 'billing.duplicate_trial_cancelled'`,
        u.id,
      );
      assert.deepEqual(audit.map((a) => a.targetId), [second.subscriptionId]);
      // A later event of the flagged duplicate (now cancelling) makes no call.
      const cancelling = { ...second, cancelAtPeriodEnd: true, providerTime: new Date(Date.now() + 1_000) };
      await deliver("subscription.updated", { kind: "subscription", snapshot: cancelling, paymentFailed: false });
      assert.deepEqual(fakes.calls("scheduleCancel").map((a) => a[0]), [second.subscriptionId]);
    });
  });
});
