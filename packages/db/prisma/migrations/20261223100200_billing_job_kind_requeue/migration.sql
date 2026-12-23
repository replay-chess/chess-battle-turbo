-- Billing provider move: QUEUED member-email sync jobs written under the retired provider-specific JobKind label move
-- to BILLING_CUSTOMER_SYNC (added by 20261223100100_billing_job_kind, a separate transaction, so the value is usable
-- here), so the new worker drains them. Data-only, bounded (queued rows of one kind; zero or a handful in every
-- environment), re-runnable (a second run matches nothing). The retired label stays in the enum (an enum value cannot
-- be dropped cheaply) and is never written again.
SET lock_timeout = '5s';

UPDATE "jobs" SET "kind" = 'BILLING_CUSTOMER_SYNC' WHERE "kind" = 'DODO_CUSTOMER_SYNC' AND "status" = 'QUEUED';
