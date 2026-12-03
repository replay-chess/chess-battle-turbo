-- C3v (Phase 10, phase-10 plan 6.7, 6.8): validates the four FKs C3 added NOT VALID. VALIDATE CONSTRAINT takes SHARE
-- UPDATE EXCLUSIVE: reads and writes continue while it scans. Ships with C3 (same owner confirmation).
-- Apply with `prisma migrate deploy` only (never `prisma db push`, never `migrate dev` on Neon).
SET lock_timeout = '5s';

ALTER TABLE games VALIDATE CONSTRAINT "games_creatorId_fkey";
ALTER TABLE games VALIDATE CONSTRAINT "games_opponentId_fkey";
ALTER TABLE tournaments VALIDATE CONSTRAINT "tournaments_createdByUserId_fkey";
ALTER TABLE tournament_participants VALIDATE CONSTRAINT "tournament_participants_userId_fkey";
