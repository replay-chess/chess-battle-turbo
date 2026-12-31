-- C3 (Phase 10 contract step, phase-10 plan 6.7; data-model 5.10). OWNER CONFIRMATION REQUIRED before this file is
-- applied to any shared database (CLAUDE.md rule 5): "This changes what deleting a user does: games against other
-- members are kept and anonymised instead of deleted." Stage A applies it only on the throwaway rc-p10 containers.
--
-- The four user FKs that cascaded a member's deletion into rows other members own become ON DELETE SET NULL:
--   games."creatorId", games."opponentId"           (a game another member played survives, the side is anonymised)
--   tournaments."createdByUserId"                    (a hosted tournament stays)
--   tournament_participants."userId"                 (finished standings stay with "displayName" = 'Deleted player')
-- Each DROP + ADD pair is ONE statement, so there is no window without a constraint; NOT VALID makes the ADD instant
-- (no scan under the lock); 20261202100300_c3v_validate_user_fks validates them under SHARE UPDATE EXCLUSIVE (no write
-- block). P2's games."whitePlayerId"/"blackPlayerId" and game_players."opponentUserId" are already SET NULL (M2).
-- Readers of game.creator, game.opponent, participant.user and tournament.createdBy are null-safe in the same release.
-- Apply with `prisma migrate deploy` only (never `prisma db push`, never `migrate dev` on Neon).
SET lock_timeout = '5s';

ALTER TABLE games ALTER COLUMN "creatorId" DROP NOT NULL;
ALTER TABLE tournaments ALTER COLUMN "createdByUserId" DROP NOT NULL;
ALTER TABLE tournament_participants ALTER COLUMN "userId" DROP NOT NULL;

ALTER TABLE games DROP CONSTRAINT "games_creatorId_fkey",
  ADD CONSTRAINT "games_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE games DROP CONSTRAINT "games_opponentId_fkey",
  ADD CONSTRAINT "games_opponentId_fkey" FOREIGN KEY ("opponentId") REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE tournaments DROP CONSTRAINT "tournaments_createdByUserId_fkey",
  ADD CONSTRAINT "tournaments_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE tournament_participants DROP CONSTRAINT "tournament_participants_userId_fkey",
  ADD CONSTRAINT "tournament_participants_userId_fkey" FOREIGN KEY ("userId") REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
