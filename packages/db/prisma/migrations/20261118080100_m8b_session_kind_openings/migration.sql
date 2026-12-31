-- M8b (Phase 8b, phase-08 plan 6.3, D8-10): the SessionKind value the opening-lines session writes (wire "openings").
-- A file of its own: a new enum value cannot be used in the transaction that adds it, and it ships one release before
-- its first writer (two-release rule: OPENINGS sessions are created only from the next web release, behind learn-v3).
-- IF NOT EXISTS makes it a no-op on a database that already has the value. Metadata-only.
-- Apply with `prisma migrate deploy` only (never `prisma db push`, never `migrate dev` on Neon).
SET lock_timeout = '5s';

ALTER TYPE "SessionKind" ADD VALUE IF NOT EXISTS 'OPENINGS';
