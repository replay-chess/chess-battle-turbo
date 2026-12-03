-- m10a (Phase 10): the six JobKind values P10's account and notification jobs write (phase-10 plan 6.1, 7.8).
-- A file of its own: a new enum value cannot be used in the transaction that adds it, and it ships one release before
-- its first writer (release N: this file plus Prisma clients in the web and the worker that know the values; release
-- N+1: the producers, which write only for members with `account-v3` on). Rolling back N+1 → N is then safe, and an
-- older worker never claims these kinds (it claims `kind = ANY(<its lane's kinds>)`). EXPORT_BUILD, ACCOUNT_PURGE and
-- DODO_CUSTOMER_SYNC already exist since M3. IF NOT EXISTS makes it a no-op on a database that already has a value.
-- Metadata-only. Apply with `prisma migrate deploy` only (never `prisma db push`, never `migrate dev` on Neon).
SET lock_timeout = '5s';

ALTER TYPE "JobKind" ADD VALUE IF NOT EXISTS 'MILESTONES_EVALUATE';
ALTER TYPE "JobKind" ADD VALUE IF NOT EXISTS 'NOTIFY_DISPATCH';
ALTER TYPE "JobKind" ADD VALUE IF NOT EXISTS 'NOTIFY_REMINDERS';
ALTER TYPE "JobKind" ADD VALUE IF NOT EXISTS 'NOTIFY_WEEKLY';
ALTER TYPE "JobKind" ADD VALUE IF NOT EXISTS 'MEMBERSHIP_PAUSE_EDGE';
ALTER TYPE "JobKind" ADD VALUE IF NOT EXISTS 'R2_SWEEP';
