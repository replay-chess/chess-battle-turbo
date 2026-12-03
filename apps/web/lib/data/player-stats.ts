// The Stats tab (phase-10 plan §8.15, D3: computed on read; §9.1 "PLY-4 / ME-20 stats": 2 statements). Server-only.
//
// One CTE over ≤ 90 days of the player's `game_players` rows in ONE pool (`game_players_userId_endedAt_gameId_idx`
// range on "endedAt", ⋈ `games_pkey` for the analysis status, which lives on games, R-01), plus the pool's
// `player_ratings` row (highest rating, the band's rating) and the best win's title in the same statement. The public
// variant (PLY-4) adds `gp.source = 'REPLAY'`; the own variant (ME-20) reads every source. The pure assembly is
// `assembleStats` (lib/profile/stats.ts); the P6 baseline gives the band's per-phase accuracy (the ochre tick).
import "server-only";
import type { PlayerStatsDTO, Pool } from "@repo/contracts/http/players";
import { Prisma } from "@repo/db";
import type { GamesDb } from "@/lib/games/snapshot.server";
import { assembleStats, ratingBand, type PhaseGame } from "@/lib/profile/stats";

const DAY_MS = 86_400_000;
export const STATS_WINDOW_DAYS = 90;
const TIME_CLASS: Record<Pool, string> = { bullet: "BULLET", blitz: "BLITZ", rapid: "RAPID", classical: "CLASSICAL", daily: "DAILY" };

/** §8.15's statement (one round trip): the window CTE, the gaps-and-islands best streak, the pool rating row. */
export function playerStatsSql(userId: bigint, pool: Pool, now: Date, replayOnly: boolean): Prisma.Sql {
  const since = new Date(now.getTime() - STATS_WINDOW_DAYS * DAY_MS);
  const src = replayOnly ? Prisma.sql`AND gp.source = 'REPLAY'::"GameSource"` : Prisma.empty;
  return Prisma.sql`WITH g AS (
  SELECT gp."gameId", gp.color, gp.result::text AS result, gp."endedAt", gp."opponentName", gp."opponentRating", gp.accuracy,
         gp."phaseAccuracy", gp.stats, ga."analysisStatus"::text AS "analysisStatus", ga."referenceId" AS ref,
         ga."openingName", ga.meta->'position'->>'name' AS "positionTitle"
    FROM game_players gp JOIN games ga ON ga.id = gp."gameId"
   WHERE gp."userId" = ${userId} AND gp."timeClass" = ${TIME_CLASS[pool]}::"TimeClass" AND gp."endedAt" > ${since}
     AND gp.result = ANY('{WIN,LOSS,DRAW}'::"PlayerResult"[]) ${src}
), runs AS (
  SELECT g.*, SUM(CASE WHEN result <> 'WIN' THEN 1 ELSE 0 END) OVER (ORDER BY "endedAt", "gameId") AS grp FROM g
)
SELECT
  (SELECT count(*) FROM g)::int AS games,
  (SELECT count(*) FILTER (WHERE result = 'WIN') FROM g)::int AS wins,
  (SELECT count(*) FILTER (WHERE result = 'DRAW') FROM g)::int AS draws,
  (SELECT count(*) FILTER (WHERE result = 'LOSS') FROM g)::int AS losses,
  (SELECT count(*) FILTER (WHERE "analysisStatus" IN ('QUEUED', 'RUNNING')) FROM g)::int AS pending,
  (SELECT COALESCE(json_agg(json_build_object('pa', "phaseAccuracy", 'st', stats)), '[]'::json) FROM g WHERE "analysisStatus" = 'DONE') AS phases,
  (SELECT json_build_object('opp', "opponentName", 'rating', "opponentRating", 'ref', ref, 'at', to_char("endedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                            'title', COALESCE("positionTitle", "openingName"))
     FROM g WHERE result = 'WIN' AND "opponentRating" IS NOT NULL ORDER BY "opponentRating" DESC, "endedAt" DESC LIMIT 1) AS best_win,
  (SELECT json_build_object('n', count(*), 'from', to_char(min("endedAt"), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'to', to_char(max("endedAt"), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
     FROM runs WHERE result = 'WIN' GROUP BY grp ORDER BY count(*) DESC, max("endedAt") DESC LIMIT 1) AS best_streak,
  (SELECT round(avg("opponentRating"))::int FROM g WHERE "opponentRating" IS NOT NULL) AS avg_opp,
  (SELECT round(100.0 * (count(*) FILTER (WHERE result = 'WIN') + 0.5 * count(*) FILTER (WHERE result = 'DRAW')) / NULLIF(count(*), 0))::int
     FROM g WHERE color = 'w') AS white_pct,
  (SELECT round(100.0 * (count(*) FILTER (WHERE result = 'WIN') + 0.5 * count(*) FILTER (WHERE result = 'DRAW')) / NULLIF(count(*), 0))::int
     FROM g WHERE color = 'b') AS black_pct,
  (SELECT json_build_object('rating', round(pr.rating)::int, 'peak', pr.peak, 'peakAt', to_char(pr."peakAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
     FROM player_ratings pr WHERE pr."userId" = ${userId} AND pr.pool = ${TIME_CLASS[pool]}::"TimeClass") AS rating`;
}

type StatsSqlRow = {
  games: number;
  wins: number;
  draws: number;
  losses: number;
  pending: number;
  phases: { pa: number[] | null; st: number[] | null }[] | null;
  best_win: { opp: string; rating: number; ref: string; at: string; title: string | null } | null;
  best_streak: { n: number; from: string; to: string } | null;
  avg_opp: number | null;
  white_pct: number | null;
  black_pct: number | null;
  rating: { rating: number; peak: number | null; peakAt: string | null } | null;
};

const num = (v: unknown): number => (typeof v === "bigint" ? Number(v) : Number(v ?? 0));

/** The P6 baseline's phase accuracy for the band's lower cell (BULLET/BLITZ/RAPID; classical and daily read RAPID). */
async function bandPhaseAccuracy(pool: Pool, rating: number | null): Promise<readonly [number, number, number] | null> {
  const band = ratingBand(rating);
  if (!band) return null;
  try {
    const { loadBaseline } = await import("@repo/chess-training/baselines/load");
    const tc = pool === "bullet" ? "BULLET" : pool === "blitz" ? "BLITZ" : "RAPID";
    const cell = loadBaseline().bands[String(band.lo)]?.[tc];
    const pa = cell?.phaseAccuracy;
    return Array.isArray(pa) && pa.length === 3 && pa.every((v) => Number.isFinite(v)) ? [pa[0]!, pa[1]!, pa[2]!] : null;
  } catch {
    // No baseline (or an unreadable one) hides the ochre tick; the stats themselves stay.
    return null;
  }
}

/** PLY-4 / ME-20. `subject` words the stat line ("You are strongest…" on the own page). */
export async function readPlayerStats(
  db: GamesDb,
  userId: bigint,
  pool: Pool,
  now: Date,
  opts: { replayOnly: boolean; subject: { self: boolean; name: string } },
): Promise<PlayerStatsDTO> {
  const rows = await db.$queryRaw<StatsSqlRow[]>(playerStatsSql(userId, pool, now, opts.replayOnly));
  const r = rows[0];
  const games = num(r?.games);
  const phases: PhaseGame[] = (r?.phases ?? []).map((p) => ({ pa: p.pa ? p.pa.map(Number) : null, st: p.st && p.st.length ? p.st.map(Number) : null }));
  const rating = r?.rating ? num(r.rating.rating) : null;
  return assembleStats(
    {
      games,
      wins: num(r?.wins),
      draws: num(r?.draws),
      losses: num(r?.losses),
      pending: num(r?.pending),
      phases,
      bestWin: r?.best_win ? { opponent: String(r.best_win.opp).slice(0, 120), rating: num(r.best_win.rating), gameRef: r.best_win.ref, at: new Date(r.best_win.at) } : null,
      bestStreak: r?.best_streak ? { n: num(r.best_streak.n), from: new Date(r.best_streak.from), to: new Date(r.best_streak.to) } : null,
      avgOpponent: r?.avg_opp === null || r?.avg_opp === undefined ? null : num(r.avg_opp),
      whitePct: r?.white_pct === null || r?.white_pct === undefined ? null : num(r.white_pct),
      blackPct: r?.black_pct === null || r?.black_pct === undefined ? null : num(r.black_pct),
    },
    {
      pool,
      headlineRating: rating,
      bandPhaseAccuracy: await bandPhaseAccuracy(pool, rating),
      highest:
        r?.rating && r.rating.peak !== null && r.rating.peakAt
          ? { rating: Math.max(num(r.rating.peak), rating ?? 0), at: new Date(r.rating.peakAt) }
          : null,
      bestWinTitle: r?.best_win?.title ?? null,
      subject: opts.subject,
    },
  );
}
