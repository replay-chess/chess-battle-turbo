// The signed webhooks of the e2e specs (fixtures/billing-webhook.ts) are what the billing webhook route accepts: a valid
// Standard Webhooks signature over the exact body (checked with the app's own verifier), the pinned version header, an
// envelope around the provider object, and a refusal to sign without a secret.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readStandardHeaders, verifyStandardWebhook, whsecKey } from "../../lib/billing/providers/standard-webhooks";
import {
  BILLING_WEBHOOK_SKIP_REASON,
  OLD_WEBHOOK_VERSION,
  PINNED_WEBHOOK_VERSION,
  billingOrder,
  billingSubscription,
  newWebhookSecret,
  signBillingWebhook,
} from "./billing-webhook";

const SECRET = newWebhookSecret();
const MEMBER = { customerRef: "ref_e2e", email: "e2e@example.test" };

function verify(body: string, headers: Record<string, string>, nowSec = Math.floor(Date.now() / 1000)) {
  return verifyStandardWebhook(body, readStandardHeaders(new Headers(headers)), [whsecKey(SECRET)], nowSec);
}

describe("billing-webhook fixture", () => {
  it("signs the exact body with the headers the route verifies; tampering or another secret fails", () => {
    const data = billingSubscription({ ...MEMBER, status: "active" });
    const signed = signBillingWebhook("subscription.active", data, { secret: SECRET, id: "msg_fixture_1" });
    assert.equal(verify(signed.body, signed.headers), null);
    assert.equal(signed.headers["webhook-id"], "msg_fixture_1");
    assert.equal(signed.headers["webhook-api-version"], PINNED_WEBHOOK_VERSION);
    assert.equal(verify(signed.body.replace('"active"', '"canceled"'), signed.headers), "bad_signature");
    const other = signBillingWebhook("subscription.active", data, { secret: newWebhookSecret(), id: "msg_fixture_1" });
    assert.equal(verify(other.body, other.headers), "bad_signature");
  });

  it("a stale signing time is refused; the envelope carries the type, the version and the object", () => {
    const signed = signBillingWebhook("order.paid", billingOrder(MEMBER), { secret: SECRET, signedAt: new Date(Date.now() - 10 * 60_000) });
    assert.equal(verify(signed.body, signed.headers), "stale_timestamp");
    const env = JSON.parse(signed.body) as { type: string; api_version: string; event_id: string; data: { status: string; customer: { external_id: string } } };
    assert.equal(env.type, "order.paid");
    assert.equal(env.api_version, PINNED_WEBHOOK_VERSION);
    assert.match(env.event_id, /^[0-9a-f-]{36}$/);
    assert.equal(env.data.status, "paid");
    assert.equal(env.data.customer.external_id, "ref_e2e");
    const old = signBillingWebhook("order.paid", billingOrder(MEMBER), { secret: SECRET, apiVersion: OLD_WEBHOOK_VERSION });
    assert.equal(old.headers["webhook-api-version"], OLD_WEBHOOK_VERSION);
    assert.equal(verify(old.body, old.headers), null, "the signature is fine; the version is what the route refuses");
  });

  it("subscription payloads: trial, ended, cancel at the period end; modified_at is the version the app orders by", () => {
    const t = new Date("2026-12-20T10:00:00Z");
    const trial = billingSubscription({ ...MEMBER, trialDays: 7, startedAt: t, status: "trialing", modifiedAt: t }) as Record<string, unknown>;
    assert.equal(trial.status, "trialing");
    assert.equal(Date.parse(String(trial.trial_end)) - t.getTime(), 7 * 86_400_000);
    assert.equal(trial.modified_at, t.toISOString());
    const ended = billingSubscription({ ...MEMBER, status: "canceled", endedAt: t }) as Record<string, unknown>;
    assert.equal(ended.ended_at, t.toISOString());
    const leaving = billingSubscription({ ...MEMBER, cancelAtPeriodEnd: true }) as Record<string, unknown>;
    assert.equal(leaving.cancel_at_period_end, true);
    assert.equal(leaving.ends_at, leaving.current_period_end);
  });

  it("refuses to sign without a secret (never sends an unsigned webhook)", () => {
    const previous = process.env.POLAR_WEBHOOK_SECRET;
    delete process.env.POLAR_WEBHOOK_SECRET;
    try {
      assert.throws(() => signBillingWebhook("order.paid", {}), (e: unknown) => e instanceof Error && e.message === BILLING_WEBHOOK_SKIP_REASON);
    } finally {
      if (previous !== undefined) process.env.POLAR_WEBHOOK_SECRET = previous;
    }
  });
});
