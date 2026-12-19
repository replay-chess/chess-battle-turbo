// Phase 12 piece of the finish statement: arena scoring (phase-12 plan §8.1, D12-1, D12-4; interface check §1.1). It
// replaces P2's legacy `tp` CTE ("until P12"), which updated the same tournament_participants rows (Postgres applies
// only one modification per row per statement), and it still writes the legacy columns (points, wins, draws, losses,
// gamesPlayed) the legacy leaderboard reads (interface check D-A).
//
//   tt     (before gp) UPDATE tournaments … SET "standingsVersion" + 1 FROM g: takes the tournament row lock for the
//          statement, so two finishes of one arena serialise and get versions N+1 and N+2, and a finalize (INT-11b)
//          that committed first makes it match nothing (the late game is not scored). Engine arenas (slug set) score
//          only while ACTIVE and not finalized; legacy arenas (slug NULL until backfill B7) keep the legacy rule: every
//          tournament game counts.
//   side   (before gp) both colours of the game with their result.
//   sc     (before gp) the points of each side from the participant row (the reference is DOM `scoreResult()`;
//          DB/test/live/tournament-score.int.test.ts proves them equal on 1,000 sequences).
//   gp SET "tournamentPoints" / "tournamentFire" (an extension of P2's gp, not a second UPDATE of game_players). NULL
//          points = the game was not scored (non-tournament game, cancelled or finalized arena).
//   tpu    UPDATE tournament_participants (score, streak, fire, colour counts, last opponent + the legacy columns).
//   SELECT standings (rows tpu wrote: FinishGameResult.standings), t_meta (the arena and its new version), t_awards
//          (each side's points and fire bonus), t_rows (the two participant rows after the update). Read them with
//          `tournamentScoreOf()`.
//
// Every non-tournament game gets the same statement with empty tt/side/sc/tpu (g's "tournamentId" is NULL), so its
// result is unchanged: tournamentPoints stays NULL, tournamentFire false, standings 0, t_* NULL.
//
// Like P3's and P9's files, this module imports only TYPES from ./finish (no ESM cycle); finish.ts applies it to every
// statement. `sc` must precede `gp` (gp's SET reads it), so it uses the `preCtes` placement of FinishFragment.
import { Prisma } from "#generated";
import { outcomeOf } from "./types";
import type { FinishFragment, FinishGameInput, FinishGameResult } from "./finish";

/** The P12 fragment: tt, side and sc before gp; gp's two SET items; tpu; the four SELECT columns. Always applies. */
export const P12_SCORING_FRAGMENT: FinishFragment = {
  name: "tpu",
  preCtes: (input: FinishGameInput) => {
    const outcome = outcomeOf(input.winner);
    return [
      {
        name: "tt",
        sql: Prisma.sql`
      UPDATE tournaments t
         SET "standingsVersion" = t."standingsVersion" + 1, "updatedAt" = now()
        FROM g
       WHERE t.id = g."tournamentId" AND t."finalizedAt" IS NULL
         AND (t.status = 'ACTIVE' OR t.slug IS NULL)
      RETURNING t.id, t.slug, t."standingsVersion" AS version, t.scoring, t."endsAt", t."participantCount"`,
      },
      {
        name: "side",
        sql: Prisma.sql`
      SELECT s.color, s.uid, s.opp,
             CASE WHEN ${outcome}::text = 'DRAW' THEN 'DRAW'
                  WHEN (s.color = 'w') = (${outcome}::text = 'WHITE') THEN 'WIN' ELSE 'LOSS' END AS res
        FROM g CROSS JOIN LATERAL (VALUES ('w', g."whitePlayerId", g."blackPlayerId"),
                                          ('b', g."blackPlayerId", g."whitePlayerId")) AS s(color, uid, opp)
       WHERE g."tournamentId" IS NOT NULL`,
      },
      {
        name: "sc",
        sql: Prisma.sql`
      SELECT p.id, p."userId", side.color, side.res, side.opp,
             ((tt.scoring->>'fire')::boolean AND p.fire) AS on_fire,
             (CASE side.res WHEN 'WIN'  THEN (tt.scoring->>'win')::int
                            WHEN 'DRAW' THEN CASE WHEN ${input.plyCount}::int < (tt.scoring->>'earlyDrawPly')::int THEN 0
                                                  ELSE (tt.scoring->>'draw')::int END
                            ELSE 0 END)
               * CASE WHEN (tt.scoring->>'fire')::boolean AND p.fire THEN 2 ELSE 1 END AS pts,
             CASE WHEN side.res = 'WIN' THEN p.streak + 1 ELSE 0 END AS streak_after,
             ((tt.scoring->>'fire')::boolean AND side.res = 'WIN' AND p.streak + 1 >= 2) AS fire_after
        FROM tt JOIN side ON true
        JOIN tournament_participants p
          ON p."tournamentId" = tt.id AND p."userId" = side.uid AND p."withdrawnAt" IS NULL`,
      },
    ];
  },
  playerSet: () => [
    Prisma.sql`"tournamentPoints" = (SELECT sc.pts FROM sc WHERE sc."userId" = p."userId")`,
    Prisma.sql`"tournamentFire" = COALESCE((SELECT sc.on_fire FROM sc WHERE sc."userId" = p."userId"), false)`,
  ],
  cte: () => Prisma.sql`
      UPDATE tournament_participants p
         SET score = p.score + sc.pts,
             points = p.points + CASE sc.res WHEN 'WIN' THEN 1 WHEN 'DRAW' THEN 0.5 ELSE 0 END,
             wins = p.wins + (sc.res = 'WIN')::int, draws = p.draws + (sc.res = 'DRAW')::int,
             losses = p.losses + (sc.res = 'LOSS')::int, "gamesPlayed" = p."gamesPlayed" + 1,
             streak = sc.streak_after, fire = sc.fire_after,
             "whiteCount" = p."whiteCount" + (sc.color = 'w')::int, "blackCount" = p."blackCount" + (sc.color = 'b')::int,
             "lastOpponentId" = sc.opp, "updatedAt" = now()
        FROM sc WHERE p.id = sc.id
      RETURNING p."userId", p."joinOrder", p.score, p."gamesPlayed", p.wins, p.draws, p.losses, p.streak, p.fire,
                p."whiteCount", p."blackCount", p."lastOpponentId"`,
  select: () => [
    Prisma.sql`(SELECT count(*) FROM tpu)::int AS standings`,
    Prisma.sql`(SELECT json_build_object('id', tt.id::text, 'slug', tt.slug, 'version', tt.version, 'endsAt', tt."endsAt",
                                         'participantCount', tt."participantCount") FROM tt) AS t_meta`,
    Prisma.sql`(SELECT json_agg(json_build_object('userId', sc."userId"::text, 'color', sc.color, 'pts', sc.pts,
                                                  'onFire', sc.on_fire)) FROM sc) AS t_awards`,
    Prisma.sql`(SELECT json_agg(json_build_object('userId', tpu."userId"::text, 'joinOrder', tpu."joinOrder",
                                                  'score', tpu.score, 'games', tpu."gamesPlayed", 'w', tpu.wins,
                                                  'd', tpu.draws, 'l', tpu.losses, 'streak', tpu.streak, 'fire', tpu.fire,
                                                  'whiteCount', tpu."whiteCount", 'blackCount', tpu."blackCount",
                                                  'lastOpponentId', tpu."lastOpponentId"::text)) FROM tpu) AS t_rows`,
  ],
};

/** Every P12 fragment, in order. finish.ts applies them to every statement. */
export const P12_FINISH_FRAGMENTS: readonly FinishFragment[] = [P12_SCORING_FRAGMENT];

/** One side's award: the points the game earned and whether the fire bonus doubled them. */
export interface TournamentAward {
  userId: bigint;
  color: "w" | "b";
  points: number;
  onFire: boolean;
}

/** A participant row after the finish (what the socket's standings mirror replaces). */
export interface ScoredParticipantRow {
  userId: bigint;
  joinOrder: number | null;
  score: number;
  games: number;
  w: number;
  d: number;
  l: number;
  streak: number;
  fire: boolean;
  whiteCount: number;
  blackCount: number;
  lastOpponentId: bigint | null;
}

/** The tournament block of a finish that scored (plan §8.5: the socket mirror applies it in `version` order). */
export interface TournamentScore {
  tournamentId: bigint;
  /** null for a legacy arena (no slug until backfill B7). */
  slug: string | null;
  /** tournaments."standingsVersion" after this statement. */
  version: number;
  endsAt: Date | null;
  participantCount: number;
  awards: TournamentAward[];
  rows: ScoredParticipantRow[];
}

function int(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function big(v: unknown): bigint | null {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isInteger(v)) return BigInt(v);
  if (typeof v === "string" && /^\d{1,20}$/.test(v)) return BigInt(v);
  return null;
}

/** json_build_object renders timestamp(3) without a zone; the column holds UTC. */
function utc(v: unknown): Date | null {
  if (typeof v !== "string" || v === "") return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function list(v: unknown): Record<string, unknown>[] {
  const parsed = typeof v === "string" ? (JSON.parse(v) as unknown) : v;
  return Array.isArray(parsed) ? (parsed.filter((x) => x && typeof x === "object") as Record<string, unknown>[]) : [];
}

/**
 * The tournament block of a finish, or null when this statement scored nothing (not a tournament game, a replayed
 * finish, a cancelled or finalized arena). The socket reloads the arena's participants when a tournament game's
 * finish reports `finished: false` (the first attempt committed, its response was lost; plan §8.5).
 */
export function tournamentScoreOf(result: Pick<FinishGameResult, "extra">): TournamentScore | null {
  const rawMeta = result.extra.t_meta;
  const meta = (typeof rawMeta === "string" ? (JSON.parse(rawMeta) as unknown) : rawMeta) as Record<string, unknown> | null | undefined;
  if (!meta || typeof meta !== "object") return null;
  const tournamentId = big(meta.id);
  if (tournamentId === null) return null;
  const awards: TournamentAward[] = list(result.extra.t_awards).flatMap((a) => {
    const userId = big(a.userId);
    const color = a.color === "w" || a.color === "b" ? a.color : null;
    return userId === null || color === null ? [] : [{ userId, color, points: int(a.pts), onFire: a.onFire === true }];
  });
  const rows: ScoredParticipantRow[] = list(result.extra.t_rows).flatMap((r) => {
    const userId = big(r.userId);
    if (userId === null) return [];
    return [
      {
        userId,
        joinOrder: r.joinOrder == null ? null : int(r.joinOrder),
        score: int(r.score),
        games: int(r.games),
        w: int(r.w),
        d: int(r.d),
        l: int(r.l),
        streak: int(r.streak),
        fire: r.fire === true,
        whiteCount: int(r.whiteCount),
        blackCount: int(r.blackCount),
        lastOpponentId: big(r.lastOpponentId),
      },
    ];
  });
  return {
    tournamentId,
    slug: typeof meta.slug === "string" ? meta.slug : null,
    version: int(meta.version),
    endsAt: utc(meta.endsAt),
    participantCount: int(meta.participantCount),
    awards,
    rows,
  };
}
