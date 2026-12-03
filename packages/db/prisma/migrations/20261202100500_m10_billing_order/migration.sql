-- P10 FIX-2 (verify-2 C1, C3): two billing ordering columns. Additive: nullable columns without defaults (no rewrite),
-- and the reconcile index rebuilt on the new ordering expression.
--
-- "lastPaymentSucceededAt": the provider time of the member's last payment.succeeded, set by the payment webhook's P10
-- effects (account-v3). A payment.failed older than it is not recorded (lib/billing/dodo-events.ts RECORD_FAILURE_SQL)
-- and sends no "Your payment didn't go through"; the success clears only a failure that is not newer than itself.
ALTER TABLE "users" ADD COLUMN "lastPaymentSucceededAt" TIMESTAMP(3);

-- "billingCheckedAt": when the daily membership-reconcile task last read this member's subscription from the provider
-- (whatever the read found). The task orders by GREATEST("subscriptionUpdatedAt", "billingCheckedAt"), so a read that
-- changes nothing moves the row to the back of the queue and the same 50 quiet rows are not re-read every day while
-- P1's "period ended an hour ago" heal rows starve behind them.
ALTER TABLE "users" ADD COLUMN "billingCheckedAt" TIMESTAMP(3);

DROP INDEX IF EXISTS users_billing_reconcile_idx;
CREATE INDEX IF NOT EXISTS users_billing_reconcile_idx ON users ((GREATEST("subscriptionUpdatedAt", "billingCheckedAt")))
  WHERE "subscriptionStatus" IN ('active','on_hold','past_due','paused','pending');
