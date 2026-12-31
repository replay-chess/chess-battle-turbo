// The coach's read of the Phase 6 Weakness Profile (phase-07 plan §4.3, §8.2 "General-thread facts"; the cross-phase
// swap of the P7 stage-A report §4, done when Phase 7 was rebased onto Phase 6).
//
// Everything goes through Phase 6's own server module (lib/train/weakness.server.ts), never a hand-written query on its
// tables:
//   - the general thread's facts (CO-3/CO-4 `scope=general`) read the profile TR-5 serves (`readWeakness`: the latest
//     snapshot with P6's own status rules, the taxonomy labels at read, the week plan);
//   - the "What should I study this week?" chip (CO-1 general, CO-8) needs only to know a profile exists: P6's Q-W1
//     (`latestSnapshotSql`, one primary-key row) read the way Home's lit slots read it (today.server.ts).
// Both answer "no profile" while the viewer's `weakness` flag is off, so the coach never speaks about a profile the
// member cannot open.
//
// The wording rule of Phase 6 (packages/chess-training/src/weakness/voice.ts, D-P6-FIX4-1): "top weakness" only for
// the top row of a real comparison with the rating band (`vs_band`); a most-frequent or own-only list names its top
// row the member's most common mistake. The facts carry that name (`naming`) and words, never a ranking the profile
// does not make. Positions never enter the facts: no example FEN or mistake ref (P6's examples can name a game the
// member has since disconnected until the `removed` recompute rewrites the snapshot, D-P6-FIX1-13).
import type { WeaknessInput } from "@repo/chess-analysis/coach/facts";
import { WEAKNESS_VOICE_REASON, weaknessVoice } from "@repo/chess-training/weakness/voice";
import type { WeaknessPayload, WeaknessRow } from "@repo/contracts/http/weakness";
import { parseWeaknessMetrics } from "@repo/db/json";
import type { Viewer } from "@/lib/auth/viewer";
import type { GamesDb } from "@/lib/games/snapshot.server";
import { latestSnapshotSql, readWeakness, weaknessEnabled } from "@/lib/train/weakness.server";

type Db = Pick<GamesDb, "$queryRaw" | "$executeRaw">;

/** The rows the general facts carry (§8.2: the top 3). */
export const COACH_WEAKNESS_ROWS = 3;

/** "Middlegame · 7 of the last 20 games" (P6 where.ts) → 7 and 20. */
const WHERE_GAMES_RE = /(\d+) of the last (\d+) games?$/;

function rate(n: number): string {
  return (Math.round(n * 10) / 10).toFixed(1);
}

/** The row's rate in words (≤ 60 safe characters, facts.ts `safeText`): the band only when the list compares with it. */
export function rateWordsOf(row: Pick<WeaknessRow, "you" | "band" | "unit">, listMode: WeaknessPayload["listMode"]): string {
  const unit = row.unit === "per100_under1min" ? "per 100 moves under 1 min" : "per 100 moves";
  const you = `${rate(row.you)} ${unit}`;
  return listMode === "vs_band" && row.band !== null ? `${you}, players at your rating ${rate(row.band)}` : you;
}

/**
 * TR-5's payload → the general facts' `weakness` (pure). READY with rows: the top three with their rate words and the
 * games they were seen in, the week plan, and the top row's name from P6's voice rule. Preliminary (5–19 analysed
 * games): the preliminary rows, always "most common mistake" (nothing is compared yet). Anything else: null (the
 * facts omit `weakness` and the study chip stays hidden).
 */
export function coachWeaknessOf(p: WeaknessPayload): WeaknessInput | null {
  if (p.status === "ready" && p.top.length > 0) {
    return {
      naming: WEAKNESS_VOICE_REASON[weaknessVoice(p.listMode, true)],
      preliminary: false,
      top: p.top.slice(0, COACH_WEAKNESS_ROWS).map((r) => {
        const m = WHERE_GAMES_RE.exec(r.where);
        return {
          theme: r.label,
          rateWords: rateWordsOf(r, p.listMode),
          gamesSeen: m ? Number(m[1]) : null,
          ofGames: m ? Number(m[2]) : null,
          // Round 10 (item 2): the page's own numbers, so the coach says them as /train/weakness shows them.
          you: r.you,
          band: p.listMode === "vs_band" ? r.band : null,
          under1min: r.unit === "per100_under1min",
        };
      }),
      weekPlan: p.weekPlan.map((w) => ({ kind: w.kind, label: w.label })),
      strength: p.breakdown?.strengths[0] ?? null,
    };
  }
  if ((p.status === "insufficient" || p.status === "computing") && p.preliminary.length > 0) {
    return {
      naming: WEAKNESS_VOICE_REASON[weaknessVoice(null, true)],
      preliminary: true,
      top: p.preliminary.slice(0, COACH_WEAKNESS_ROWS).map((r) => ({
        theme: r.label,
        rateWords: `seen in ${r.seenIn} of ${r.of} games, preliminary`,
        gamesSeen: r.seenIn,
        ofGames: r.of,
      })),
      weekPlan: null,
    };
  }
  return null;
}

/** The general facts' weakness for the viewer (CO-3/CO-4 `scope=general`): null with the flag off or no profile. */
export async function loadCoachWeakness(db: Db, viewer: Viewer, now: Date): Promise<WeaknessInput | null> {
  if (!(await weaknessEnabled(viewer))) return null;
  const { payload } = await readWeakness(viewer, now, { db: db as GamesDb });
  return coachWeaknessOf(payload);
}

/** One Q-W1 row (P6 `latestSnapshotSql`). */
type SnapshotHead = { status: string; metrics: unknown };

/**
 * Does the member have a profile the coach can talk about (the study chip, §4.3 "if a weakness snapshot exists")? The
 * same reading as `coachWeaknessOf`: a READY snapshot with rows, or an INSUFFICIENT one with preliminary rows. A
 * document an older or newer build wrote reads as no profile, as P6's own readers do.
 */
export function snapshotHasPatterns(row: SnapshotHead | undefined): boolean {
  if (!row) return false;
  const metrics = parseWeaknessMetrics(row.metrics);
  if (!metrics) return false;
  if (row.status === "READY") return metrics.rows.length > 0;
  if (row.status === "INSUFFICIENT") return metrics.preliminary.length > 0;
  return false;
}

/** The study chip's input (CO-1 general, CO-8): false with the flag off, else one primary-key read (Q-W1). */
export async function hasCoachWeakness(db: Pick<GamesDb, "$queryRaw">, viewer: Viewer): Promise<boolean> {
  if (!(await weaknessEnabled(viewer))) return false;
  const rows = await db.$queryRaw<SnapshotHead[]>(latestSnapshotSql(viewer.id));
  return snapshotHasPatterns(rows[0]);
}
