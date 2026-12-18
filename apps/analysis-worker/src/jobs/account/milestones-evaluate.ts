// MILESTONES_EVALUATE (phase-10 plan §7.8, §8.9): the v1 milestone catalogue for one member. One read batch (the
// member's ref, reviewed games, ratings, training streak, fixed bank cards, legend mates and legend sets, podium
// finishes from P12's frozen `finalRank`, the stored rows) → @repo/domain/milestones/definitions `evaluateMilestones` and
// `upsertDecision` → ONE guarded batch: the changed rows upserted (`ON CONFLICT ("userId", kind, key)`), `notifiedAt`
// set for the new awards, the job DONE (or re-queued when a trigger arrived while it ran: `payload.rerun`). Then one
// `milestone:awarded` per new award to the member's room through `/internal/emit` (kid `wk`), unless the run is silent
// (B14). Idempotent: running it twice awards nothing new.
//
// RATING_PEAK keeps its awarded peak and games count in `detail` ("Peak 1520 in blitz · 23 games"): the table has no
// meta column (M10), and the re-award rule (peak +10 over ≥ 5 more rated games) needs both.
import { milestoneAwardedDedupeKey } from "@repo/contracts/socket/user";
import {
  evaluateMilestones,
  upsertDecision,
  type MilestoneEvaluation,
  type MilestoneInputs,
  type MilestoneKind,
  type StoredMilestone,
} from "@repo/domain/milestones/definitions";
import { PODIUM_FINISHES_SQL, podiumOf } from "@repo/domain/milestones/tournament-standings";
import { idStr, num, stmt, type Row, type Statement } from "../../db/client";
import { lockGuardStatement, rerunIfFlaggedStatement, rescheduleToken } from "../../queue/outcome";
import type { JobHandler } from "../types";
import type { AccountDeps } from "./deps";

/** A trigger that arrived while the job ran re-queues it this much later (the producers' debounce). */
export const MILESTONES_RERUN_DELAY_SEC = 60;

const LEGEND_OF = `CASE WHEN cp."heroSide" = 'b' THEN cp."blackPlayerId" ELSE cp."whitePlayerId" END`;

/** The read batch of one member (§8.9 "one batched read per user"). */
export function milestoneInputStatements(userId: string): Statement[] {
  return [
    stmt(`SELECT "referenceId" AS ref FROM users WHERE id = $1::bigint`, [userId]),
    stmt(
      `SELECT count(*)::int AS n FROM game_players gp JOIN games g ON g.id = gp."gameId"
        WHERE gp."userId" = $1::bigint AND g."analysisStatus" = 'DONE'`,
      [userId],
    ),
    stmt(
      `SELECT lower(pool::text) AS pool, peak, games, (extract(epoch FROM "peakAt") * 1000)::float8 AS "peakAtMs"
         FROM player_ratings WHERE "userId" = $1::bigint AND peak IS NOT NULL ORDER BY pool`,
      [userId],
    ),
    stmt(`SELECT COALESCE(max("dayStreakBest"), 0)::int AS best FROM training_profiles WHERE "userId" = $1::bigint`, [userId]),
    stmt(
      `SELECT count(*)::int AS n FROM training_cards
        WHERE "userId" = $1::bigint AND deck = 'BANK' AND state = 'REVIEW' AND stability >= 21`,
      [userId],
    ),
    // The earliest won LEGEND_BOT game ending in mate per legend (the legend is the hero of the practice position).
    stmt(
      `SELECT DISTINCT ON (l.id) COALESCE(l.slug, l.id::text) AS slug, l.name, g."referenceId" AS "gameRef", g.fen,
              (extract(epoch FROM COALESCE(gp."endedAt", g."updatedAt")) * 1000)::float8 AS "atMs"
         FROM game_players gp
         JOIN games g ON g.id = gp."gameId"
         JOIN chess_positions cp ON cp.id = g."chessPositionId"
         JOIN legends l ON l.id = ${LEGEND_OF}
        WHERE gp."userId" = $1::bigint AND g.mode = 'LEGEND_BOT' AND gp.result = 'WIN' AND g."endMethod" = 'CHECKMATE'
        ORDER BY l.id, gp."endedAt" NULLS LAST`,
      [userId],
    ),
    // Per legend with a practice set: positions of the set this member played, the set's size, the last one played.
    stmt(
      `WITH sets AS (
         SELECT ${LEGEND_OF} AS legend, count(*)::int AS total FROM chess_positions cp
          WHERE cp."practiceOrder" IS NOT NULL AND ${LEGEND_OF} IS NOT NULL GROUP BY 1
       ), played AS (
         SELECT ${LEGEND_OF} AS legend, g."chessPositionId", max(COALESCE(gp."endedAt", g."updatedAt")) AS at
           FROM game_players gp JOIN games g ON g.id = gp."gameId" JOIN chess_positions cp ON cp.id = g."chessPositionId"
          WHERE gp."userId" = $1::bigint AND g.mode = 'LEGEND_BOT' AND gp."endedAt" IS NOT NULL AND cp."practiceOrder" IS NOT NULL
          GROUP BY 1, 2
       )
       SELECT COALESCE(l.slug, l.id::text) AS slug, l.name, s.total, count(p."chessPositionId")::int AS played,
              (extract(epoch FROM max(p.at)) * 1000)::float8 AS "lastAtMs",
              (SELECT g2.fen FROM games g2 JOIN game_players gp2 ON gp2."gameId" = g2.id
                 JOIN chess_positions cp2 ON cp2.id = g2."chessPositionId"
                WHERE gp2."userId" = $1::bigint AND g2.mode = 'LEGEND_BOT' AND cp2."practiceOrder" IS NOT NULL
                  AND CASE WHEN cp2."heroSide" = 'b' THEN cp2."blackPlayerId" ELSE cp2."whitePlayerId" END = l.id
                ORDER BY gp2."endedAt" DESC NULLS LAST LIMIT 1) AS "lastFen"
         FROM played p JOIN sets s ON s.legend = p.legend JOIN legends l ON l.id = p.legend
        GROUP BY l.id, l.slug, l.name, s.total`,
      [userId],
    ),
    stmt(PODIUM_FINISHES_SQL, [[userId], null, null]),
    stmt(
      `SELECT kind, key, progress, title, detail, (extract(epoch FROM "achievedAt") * 1000)::float8 AS "achievedAtMs",
              (extract(epoch FROM "notifiedAt") * 1000)::float8 AS "notifiedAtMs"
         FROM user_milestones WHERE "userId" = $1::bigint`,
      [userId],
    ),
  ];
}

const dateOrNull = (v: unknown) => (v === null || v === undefined ? null : new Date(num(v)));

/** "Peak 1520 in blitz · 23 games" ↔ { peak, games }. */
export function ratingPeakDetail(meta: Record<string, number | string> | null, pool: string): string | null {
  if (!meta || typeof meta.peak !== "number") return null;
  return `Peak ${meta.peak} in ${pool}${typeof meta.games === "number" ? ` · ${meta.games} games` : ""}`;
}

export function ratingPeakMeta(detail: string | null, title: string | null): Record<string, number> | null {
  const peak = /Peak (\d{2,4})/.exec(detail ?? "")?.[1] ?? /high: (\d{2,4})/.exec(title ?? "")?.[1];
  if (!peak) return null;
  const games = /(\d+) games/.exec(detail ?? "")?.[1];
  // A row written without the games count (a persona, an older build) counts as awarded at 0 games.
  return { peak: Number(peak), games: games ? Number(games) : 0 };
}

export function inputsOf(rows: Row[][]): { ref: string | null; inputs: MilestoneInputs; stored: (StoredMilestone & { title: string })[] } {
  const [refRows, reviewed, ratings, streak, fixed, mates, sets, podiums, stored] = rows;
  return {
    ref: refRows?.[0]?.ref ? String(refRows[0].ref) : null,
    inputs: {
      reviewedGames: num(reviewed?.[0]?.n ?? 0),
      ratings: (ratings ?? []).map((r) => ({ pool: String(r.pool), peak: num(r.peak), peakAt: dateOrNull(r.peakAtMs), games: num(r.games) })),
      dayStreakBest: num(streak?.[0]?.best ?? 0),
      bankFixed: num(fixed?.[0]?.n ?? 0),
      legendMates: (mates ?? []).map((m) => ({
        legendSlug: String(m.slug).slice(0, 60),
        legendName: String(m.name),
        gameRef: String(m.gameRef),
        fen: typeof m.fen === "string" ? m.fen : null,
        at: new Date(num(m.atMs)),
      })),
      legendSets: (sets ?? []).map((s) => ({
        legendSlug: String(s.slug).slice(0, 60),
        legendName: String(s.name),
        played: num(s.played),
        total: num(s.total),
        lastFen: typeof s.lastFen === "string" ? s.lastFen : null,
        lastAt: dateOrNull(s.lastAtMs),
      })),
      podiums: (podiums ?? []).map(podiumOf).map((p) => ({ tournamentKey: p.tournamentKey, tournamentName: p.tournamentName, rank: p.rank, at: p.at, slug: p.slug, fen: p.fen })),
    },
    stored: (stored ?? []).map((s) => {
      const kind = String(s.kind) as MilestoneKind;
      const title = String(s.title ?? "");
      const detail = typeof s.detail === "string" ? s.detail : null;
      return {
        kind,
        key: String(s.key ?? ""),
        progress: num(s.progress),
        achievedAt: dateOrNull(s.achievedAtMs),
        notifiedAt: dateOrNull(s.notifiedAtMs),
        meta: kind === "RATING_PEAK" ? ratingPeakMeta(detail, title) : null,
        title,
      };
    }),
  };
}

export interface MilestoneWrite {
  evaluation: MilestoneEvaluation;
  detail: string | null;
  achievedAt: Date | null;
  notifiedAt: Date | null;
  /** A toast goes out for this row. */
  announce: boolean;
}

/** What to write: only rows whose decision says so; `silent` awards mark `notifiedAt` without a toast. */
export function planWrites(
  evaluations: readonly MilestoneEvaluation[],
  stored: readonly (StoredMilestone & { title: string })[],
  now: Date,
  silent: boolean,
): MilestoneWrite[] {
  const out: MilestoneWrite[] = [];
  for (const e of evaluations) {
    const prev = stored.find((s) => s.kind === e.kind && s.key === e.key) ?? null;
    const d = upsertDecision(prev, e);
    const detail = e.kind === "RATING_PEAK" ? ratingPeakDetail(e.meta, e.key) : e.detail;
    const titleChanged = prev !== null && prev.title !== e.title && e.kind !== "RATING_PEAK";
    if (!d.write && !titleChanged) continue;
    const notifiedAt = d.notify ? now : d.resetNotified ? null : (prev?.notifiedAt ?? null);
    out.push({ evaluation: e, detail, achievedAt: d.achievedAt, notifiedAt, announce: d.notify && !silent });
  }
  return out;
}

export function upsertMilestonesStatement(userId: string, writes: readonly MilestoneWrite[], nowMs: number): Statement {
  const ts = (d: Date | null) => (d ? d.toISOString() : null);
  return stmt(
    `INSERT INTO user_milestones ("userId", kind, key, title, detail, fen, href, progress, target, "achievedAt", "notifiedAt",
                              "defVersion", "updatedAt")
SELECT $1::bigint, t.kind, t.key, t.title, t.detail, t.fen, t.href, t.progress, t.target,
       (t.ach AT TIME ZONE 'UTC'), (t.notified AT TIME ZONE 'UTC'), 1, ($12::timestamptz AT TIME ZONE 'UTC')
  FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::int[], $9::int[],
              $10::timestamptz[], $11::timestamptz[]) AS t(kind, key, title, detail, fen, href, progress, target, ach, notified)
ON CONFLICT ("userId", kind, key) DO UPDATE SET
  title = EXCLUDED.title, detail = EXCLUDED.detail, fen = EXCLUDED.fen, href = EXCLUDED.href,
  progress = EXCLUDED.progress, target = EXCLUDED.target, "achievedAt" = EXCLUDED."achievedAt",
  "notifiedAt" = EXCLUDED."notifiedAt", "updatedAt" = EXCLUDED."updatedAt"
RETURNING kind, key`,
    [
      userId,
      writes.map((w) => w.evaluation.kind),
      writes.map((w) => w.evaluation.key.slice(0, 60)),
      writes.map((w) => w.evaluation.title.slice(0, 80)),
      writes.map((w) => (w.detail ? w.detail.slice(0, 160) : null)),
      writes.map((w) => (w.evaluation.fen ? w.evaluation.fen.slice(0, 100) : null)),
      writes.map((w) => (w.evaluation.href ? w.evaluation.href.slice(0, 200) : null)),
      writes.map((w) => w.evaluation.progress),
      writes.map((w) => w.evaluation.target),
      writes.map((w) => ts(w.achievedAt)),
      writes.map((w) => ts(w.notifiedAt)),
      new Date(nowMs).toISOString(),
    ],
  );
}

export function milestonesEvaluateHandler(deps: AccountDeps): JobHandler<"MILESTONES_EVALUATE"> {
  void deps;
  return {
    kind: "MILESTONES_EVALUATE",
    async run(ctx) {
      const userId = ctx.payload.userId;
      const nowMs = ctx.clock.now();
      const now = new Date(nowMs);
      const { ref, inputs, stored } = inputsOf(await ctx.db.batch(milestoneInputStatements(userId)));
      const token = rescheduleToken(ctx.me, ctx.job.id, ctx.job.attempts);
      if (!ref) {
        // The member is gone (account deletion cascades the job's rows): nothing to evaluate.
        await ctx.db.batch([
          lockGuardStatement(ctx.job.id, ctx.me),
          rerunIfFlaggedStatement({ jobId: ctx.job.id, me: ctx.me, rerunDelaySec: MILESTONES_RERUN_DELAY_SEC, token, result: { skipped: "no_user" } }),
        ]);
        return "done";
      }
      const evaluations = evaluateMilestones(inputs, stored, now);
      const writes = planWrites(evaluations, stored, now, ctx.payload.silent === true);
      const announce = writes.filter((w) => w.announce);
      const result = {
        trigger: ctx.payload.trigger,
        evaluated: evaluations.length,
        written: writes.length,
        awarded: announce.length,
        silent: ctx.payload.silent === true,
      };
      await ctx.db.batch([
        lockGuardStatement(ctx.job.id, ctx.me),
        ...(writes.length ? [upsertMilestonesStatement(userId, writes, nowMs)] : []),
        rerunIfFlaggedStatement({ jobId: ctx.job.id, me: ctx.me, rerunDelaySec: MILESTONES_RERUN_DELAY_SEC, token, result }),
      ]);
      ctx.heartbeat.noteWrite();
      for (const w of announce) {
        const e = w.evaluation;
        await ctx.emitter.emit(
          "milestone:awarded",
          { v: 1, kind: e.kind, key: e.key.slice(0, 80), title: e.title.slice(0, 80), detail: w.detail ? w.detail.slice(0, 120) : null },
          [ref],
          { dedupeKey: milestoneAwardedDedupeKey(ref, e.kind, e.key).slice(0, 120) },
        );
      }
      ctx.log.info("milestones evaluated", { userId: idStr(userId), ...result });
      return "done";
    },
  };
}
