-- kind: expand
-- m13a (Phase 13, phase-13 plan 6.1): the BACKUP job kind (nightly pg_dump -> age -> R2, written by the analysis
-- worker's backup handler). A file of its own: a new enum value cannot be used in the transaction that adds it
-- (DM 11.1 rule 3). Write order: this migration, then web and worker images that know the value, then the worker's
-- planner inserts the first BACKUP row (only with BACKUP_ENABLED=true; false on dev). An older worker never claims the
-- kind (it claims kind = ANY(<its lane's kinds>)). IF NOT EXISTS makes it a no-op where the value already exists.
-- Metadata-only. Apply with `prisma migrate deploy` only (never `prisma db push`, never `migrate dev` on Neon).
SET lock_timeout = '5s';

ALTER TYPE "JobKind" ADD VALUE IF NOT EXISTS 'BACKUP';
