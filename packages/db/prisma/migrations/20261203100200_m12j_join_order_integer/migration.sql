-- M12j (P12, verify-1 correctness finding 6): tournament_participants."joinOrder" SMALLINT → INTEGER.
--
-- The join takes its joinOrder from tournaments."joinSeq" (INTEGER), which every join increments and no leave
-- decrements (D12-13: the commit order of the join). Join/leave churn in a long lobby (the per-member limit allows about
-- five cycles a minute) passed 32,767 within days, after which every join of that tournament failed with
-- "smallint out of range" (500). INTEGER matches the counter, so the column can never overflow in practice.
--
--   * a type widening of a small table (≤ 256 rows per tournament; 18 legacy tournaments in production): one short
--     rewrite under ACCESS EXCLUSIVE, bounded by lock_timeout; the rank index is rebuilt with it;
--   * re-runnable: altering an INTEGER column to INTEGER is a no-op;
--   * expand-only: no value changes, every reader already reads a JS number.
SET lock_timeout = '5s';

ALTER TABLE "tournament_participants" ALTER COLUMN "joinOrder" TYPE INTEGER;
