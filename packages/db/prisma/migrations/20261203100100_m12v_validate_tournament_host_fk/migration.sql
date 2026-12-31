SET lock_timeout = '5s';
-- M12v (Phase 12, phase-12 plan 6.5; DM §11.1 rule 3): validates the host FK M12 added NOT VALID
-- (20261203100000_m12_tournaments_admin). VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE: reads and writes of
-- tournaments continue while it scans (every legacy row has "hostUserId" NULL, so nothing can fail).
-- Apply with `prisma migrate deploy` only (never `prisma db push`, never `migrate dev` on Neon).

ALTER TABLE tournaments VALIDATE CONSTRAINT "tournaments_hostUserId_fkey";
