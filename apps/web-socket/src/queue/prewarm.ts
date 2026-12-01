// Neon prewarm for the queue (phase-09 plan 7.8, 9.8): the first `queue:join` after ≥ 4 minutes without a database
// statement wakes the compute with `SELECT 1` while the member searches, so the match insert does not pay the cold
// start (Neon suspends after 5 idle minutes). When the join runs the identity read anyway (a member this process has
// not seen), that read is the prewarm and no `SELECT 1` is sent (plan 7.7). At most one statement per search session.

/** A statement older than this means the compute may be asleep (Neon suspends after 5 min idle). */
export const PREWARM_IDLE_MS = 4 * 60 * 1000;

export function prewarmDue(lastStatementAt: number | null, now: number): boolean {
  return lastStatementAt === null || now - lastStatementAt >= PREWARM_IDLE_MS;
}
