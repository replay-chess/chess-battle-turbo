// Milestones v1 (phase-10 plan §8.9; product copy needs the owner's sign-off, §14 Q8). The catalogue and its pure
// evaluators: the worker's MILESTONES_EVALUATE job (and the `p10-milestones` backstop slice) reads one batched set of
// plain inputs per user, calls `evaluateMilestones`, and upserts what `upsertDecision` says, idempotently
// (`ON CONFLICT ("userId", kind, key)`), emitting `milestone:awarded` only when `notify` is true.
//
// Lives in @repo/domain (not apps/web) because the worker imports it and its image does not contain apps/web
// (P10 WP0-DOMAIN hand-back). Imported by path: `@repo/domain/milestones/definitions`. Pure, no `server-only` guard.

export const MILESTONE_KINDS = [
  "FIRST_REVIEW",
  "REVIEWS_100",
  "RATING_PEAK",
  "STREAK_7",
  "BANK_FIXED_50",
  "MATE_LIKE_LEGEND",
  "LEGEND_SET",
  "TOURNAMENT_PODIUM",
] as const;
export type MilestoneKind = (typeof MILESTONE_KINDS)[number];

/** RATING_PEAK is re-awarded when the peak rose this much … */
export const RATING_PEAK_STEP = 10;
/** … over at least this many rated games since the last award (and the first award needs this many games). */
export const RATING_PEAK_MIN_GAMES = 5;

/**
 * Decorative mini-board positions for kinds without a triggering game (§8.9 "a fixed decorative position per kind");
 * every one is a legal position (the unit test replays them with chess.js).
 */
export const DECORATIVE_FEN: Readonly<Record<MilestoneKind, string>> = {
  // after 1.e4 e5 2.Nf3 Nc6 3.Bb5 (the Ruy Lopez: a first reviewed game)
  FIRST_REVIEW: "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
  // after 1.d4 d5 2.c4 (the Queen's Gambit)
  REVIEWS_100: "rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq - 0 2",
  // the Opera Game after 9...b5 (the settings preview position)
  RATING_PEAK: "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10",
  // a white pawn about to promote
  STREAK_7: "8/4P1k1/8/8/8/8/5K2/8 w - - 0 1",
  // Lucena-type rook ending
  BANK_FIXED_50: "1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1",
  // the Opera Game's final mate (17.Rd8#)
  MATE_LIKE_LEGEND: "1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17",
  // the starting position
  LEGEND_SET: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  // both sides castled (a tournament middlegame)
  TOURNAMENT_PODIUM: "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2PP1N2/PP3PPP/RNBQ1RK1 w - - 1 7",
};

/** The inputs of one user's evaluation (one batched read, §8.9 "Evaluator" column). */
export interface MilestoneInputs {
  /** `count(*)` of the user's games with `analysisStatus = 'DONE'`. */
  reviewedGames: number;
  /** `player_ratings` rows. */
  ratings: readonly { pool: string; peak: number; peakAt: Date | null; games: number }[];
  /** `training_profiles."dayStreakBest"`. */
  dayStreakBest: number;
  /** `count(training_cards WHERE deck='BANK' AND state='REVIEW' AND stability ≥ 21)`. */
  bankFixed: number;
  /** Won LEGEND_BOT games ending in CHECKMATE on a legend's position (earliest first per legend). */
  legendMates: readonly { legendSlug: string; legendName: string; gameRef: string; fen: string | null; at: Date }[];
  /** Per legend: distinct practice positions played / the legend's practice set size. */
  legendSets: readonly { legendSlug: string; legendName: string; played: number; total: number; lastFen: string | null; lastAt: Date | null }[];
  /**
   * Podium finishes (rank ≤ 3) in finished tournaments, or null while the data source does not exist (the evaluator
   * skips the kind). Since P12 the source is the frozen `finalRank` of finalized tournaments
   * (`DOM/milestones/tournament-standings.ts` `PODIUM_FINISHES_SQL`). `tournamentKey` stays the tournament's
   * `referenceId` (P12 tournaments have a slug too, but re-keying would re-award existing rows; the legacy
   * `/tournament/{referenceId}` page is switched to `/t/<slug>` by P12-E2 when tournaments-v3 is on).
   */
  podiums: readonly { tournamentKey: string; tournamentName: string; rank: number; at: Date; slug?: string | null; fen?: string | null }[] | null;
}

/** What the evaluator wants stored for one `(kind, key)`. */
export interface MilestoneEvaluation {
  kind: MilestoneKind;
  key: string;
  title: string;
  detail: string | null;
  fen: string | null;
  href: string | null;
  progress: number;
  target: number;
  /** When the goal was met (null = not yet). For RATING_PEAK, the peak's own time. */
  achievedAt: Date | null;
  /** RATING_PEAK keeps the awarded peak and the games count at the award. */
  meta: Record<string, number | string> | null;
}

const clampProgress = (n: number, target: number) => Math.max(0, Math.min(Math.floor(n), target));

const POOL_NAMES: Record<string, string> = { bullet: "bullet", blitz: "blitz", rapid: "rapid", classical: "classical", daily: "daily" };

/** Stored state of a milestone row (for the re-award rule and the toast decision). */
export interface StoredMilestone {
  kind: MilestoneKind;
  key: string;
  progress: number;
  achievedAt: Date | null;
  notifiedAt: Date | null;
  meta: Record<string, unknown> | null;
}

/**
 * Evaluates the v1 catalogue over plain inputs. `stored` is only read by RATING_PEAK (its last awarded peak and games
 * count); every other kind is a pure function of the inputs.
 */
export function evaluateMilestones(inputs: MilestoneInputs, stored: readonly StoredMilestone[], now: Date): MilestoneEvaluation[] {
  const out: MilestoneEvaluation[] = [];
  const reached = (ok: boolean) => (ok ? now : null);

  out.push({
    kind: "FIRST_REVIEW",
    key: "",
    title: "First game reviewed",
    detail: null,
    fen: DECORATIVE_FEN.FIRST_REVIEW,
    href: "/games",
    progress: clampProgress(inputs.reviewedGames, 1),
    target: 1,
    achievedAt: reached(inputs.reviewedGames >= 1),
    meta: null,
  });
  out.push({
    kind: "REVIEWS_100",
    key: "",
    title: "First 100 games reviewed",
    detail: null,
    fen: DECORATIVE_FEN.REVIEWS_100,
    href: "/games",
    progress: clampProgress(inputs.reviewedGames, 100),
    target: 100,
    achievedAt: reached(inputs.reviewedGames >= 100),
    meta: null,
  });

  for (const r of inputs.ratings) {
    const prev = stored.find((s) => s.kind === "RATING_PEAK" && s.key === r.pool);
    const awardedPeak = typeof prev?.meta?.peak === "number" ? prev.meta.peak : null;
    const awardedGames = typeof prev?.meta?.games === "number" ? prev.meta.games : null;
    const firstAward = awardedPeak === null && r.games >= RATING_PEAK_MIN_GAMES;
    const reAward =
      awardedPeak !== null &&
      awardedGames !== null &&
      r.peak - awardedPeak >= RATING_PEAK_STEP &&
      r.games - awardedGames >= RATING_PEAK_MIN_GAMES;
    const peak = firstAward || reAward ? r.peak : (awardedPeak ?? r.peak);
    const name = POOL_NAMES[r.pool] ?? r.pool;
    out.push({
      kind: "RATING_PEAK",
      key: r.pool,
      title: `New ${name} high: ${peak}`,
      detail: null,
      fen: DECORATIVE_FEN.RATING_PEAK,
      href: "/play",
      progress: firstAward || reAward || awardedPeak !== null ? 1 : 0,
      target: 1,
      achievedAt: firstAward || reAward ? (r.peakAt ?? now) : (prev?.achievedAt ?? null),
      meta: firstAward || reAward ? { peak: r.peak, games: r.games } : awardedPeak !== null ? { peak: awardedPeak, games: awardedGames ?? r.games } : null,
    });
  }

  out.push({
    kind: "STREAK_7",
    key: "",
    title: "7-day training streak",
    detail: null,
    fen: DECORATIVE_FEN.STREAK_7,
    href: "/train",
    progress: clampProgress(inputs.dayStreakBest, 7),
    target: 7,
    achievedAt: reached(inputs.dayStreakBest >= 7),
    meta: null,
  });
  out.push({
    kind: "BANK_FIXED_50",
    key: "",
    title: "50 mistakes fixed",
    detail: null,
    fen: DECORATIVE_FEN.BANK_FIXED_50,
    href: "/train",
    progress: clampProgress(inputs.bankFixed, 50),
    target: 50,
    achievedAt: reached(inputs.bankFixed >= 50),
    meta: null,
  });

  for (const m of inputs.legendMates) {
    out.push({
      kind: "MATE_LIKE_LEGEND",
      key: m.legendSlug,
      title: `Mate like ${m.legendName}`,
      detail: null,
      fen: m.fen ?? DECORATIVE_FEN.MATE_LIKE_LEGEND,
      href: `/review/${m.gameRef}`,
      progress: 1,
      target: 1,
      achievedAt: m.at,
      meta: null,
    });
  }

  for (const s of inputs.legendSets) {
    if (s.total < 1 || s.played < 1) continue;
    const done = s.played >= s.total;
    out.push({
      kind: "LEGEND_SET",
      key: s.legendSlug,
      // One position: "Play the Paul Morphy position", never "Play all 1 … positions" (verify-1 UI 11).
      title: s.total === 1 ? `Play the ${s.legendName} position` : `Play all ${s.total} ${s.legendName} positions`,
      detail: null,
      fen: s.lastFen ?? DECORATIVE_FEN.LEGEND_SET,
      href: `/legends/${s.legendSlug}`,
      progress: clampProgress(s.played, s.total),
      target: s.total,
      achievedAt: done ? (s.lastAt ?? now) : null,
      meta: null,
    });
  }

  if (inputs.podiums) {
    for (const p of inputs.podiums) {
      if (p.rank < 1 || p.rank > 3) continue;
      out.push({
        kind: "TOURNAMENT_PODIUM",
        key: p.tournamentKey,
        title: `Top 3 in ${p.tournamentName}`,
        detail: null,
        // Phase-12 plan §8.7: the results page and position 0 as the mini board (the key stays the referenceId).
        fen: p.fen ?? DECORATIVE_FEN.TOURNAMENT_PODIUM,
        href: p.slug ? `/t/${p.slug}/results` : `/tournament/${p.tournamentKey}`,
        progress: 1,
        target: 1,
        achievedAt: p.at,
        meta: { rank: p.rank },
      });
    }
  }
  return out;
}

export interface UpsertDecision {
  /** Nothing changed: skip the write. */
  write: boolean;
  /** The `achievedAt` to store (the first award's time is kept, except a RATING_PEAK re-award). */
  achievedAt: Date | null;
  /** Emit `milestone:awarded` and set `notifiedAt` (the award is new and nobody was told yet). */
  notify: boolean;
  /** A RATING_PEAK re-award clears `notifiedAt` so the new high is announced once. */
  resetNotified: boolean;
}

/**
 * The idempotent upsert (§8.9): `achievedAt = COALESCE(stored, new)`, so an award happens once; a RATING_PEAK
 * re-award (higher peak in `meta`) replaces the title and `achievedAt` and is announced again. A toast goes out only
 * when `achievedAt` goes from null to set (or a re-award) and the row was not notified yet.
 */
export function upsertDecision(stored: StoredMilestone | null, next: MilestoneEvaluation): UpsertDecision {
  if (!stored) {
    return { write: true, achievedAt: next.achievedAt, notify: next.achievedAt !== null, resetNotified: false };
  }
  const storedPeak = typeof stored.meta?.peak === "number" ? stored.meta.peak : null;
  const nextPeak = typeof next.meta?.peak === "number" ? next.meta.peak : null;
  if (next.kind === "RATING_PEAK" && storedPeak !== null && nextPeak !== null && nextPeak > storedPeak) {
    return { write: true, achievedAt: next.achievedAt, notify: true, resetNotified: true };
  }
  const achievedAt = stored.achievedAt ?? next.achievedAt;
  const becameAchieved = stored.achievedAt === null && next.achievedAt !== null;
  const write = next.progress !== stored.progress || becameAchieved;
  return { write, achievedAt, notify: becameAchieved && stored.notifiedAt === null, resetNotified: false };
}

/** NEXT goals (§8.9): the `n` unachieved milestones closest to done (`progress / target`), ties in catalogue order. */
export function nextGoals<T extends Pick<MilestoneEvaluation, "kind" | "progress" | "target" | "achievedAt">>(items: readonly T[], n = 2): T[] {
  const order = (k: MilestoneKind) => MILESTONE_KINDS.indexOf(k);
  return items
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => item.achievedAt === null && item.target > 0)
    .sort((a, b) => {
      const d = b.item.progress / b.item.target - a.item.progress / a.item.target;
      if (d !== 0) return d;
      const k = order(a.item.kind) - order(b.item.kind);
      return k !== 0 ? k : a.i - b.i;
    })
    .slice(0, n)
    .map(({ item }) => item);
}
