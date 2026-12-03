/**
 * Rating history and the headline rating (P10 §8.14). Pure: the DAL reads the player's rated `game_players` rows of
 * one pool in the 90-day window (`"ratingAfter" IS NOT NULL`, ordered by `"endedAt"`) plus, when the first row has no
 * `"ratingBefore"`, the latest `"ratingAfter"` before the window; this module turns them into the ≤ 60-point series of
 * the `RatingHistory` contract and picks the headline pool.
 */
import type { Pool, RatingHistory } from "@repo/contracts/http/players";

export const RATING_HISTORY_WINDOW_DAYS = 90;
export const RATING_HISTORY_POINTS = 60;
/** Fewer rated games than this in a pool: the rating is provisional ("1184?"). */
export const PROVISIONAL_GAMES = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One rated game of the pool, oldest first. */
export interface RatedGameRow {
  endedAt: Date;
  ratingBefore: number | null;
  ratingAfter: number;
}

export interface RatingHistoryInput {
  pool: Pool;
  rows: readonly RatedGameRow[];
  /** The latest `"ratingAfter"` before the window (LIMIT 1), used when the first row has no `"ratingBefore"`. */
  carryOver?: { at: Date; rating: number } | null;
  now: Date;
  windowDays?: number;
  maxPoints?: number;
}

type Pt = { t: number; r: number };

/** "blitz rating over 90 days, from 1146 to 1184, peak 1231". */
export function ratingHistoryAria(pool: Pool, first: number | null, last: number | null, peak: number | null, days = RATING_HISTORY_WINDOW_DAYS): string {
  if (first === null || last === null || peak === null) return `${pool} rating over ${days} days: no rated games`;
  return `${pool} rating over ${days} days, from ${first} to ${last}, peak ${peak}`;
}

/**
 * Keeps the last point of each non-empty time bucket, plus the first, the last and the peak point; the bucket count
 * shrinks until the result fits in `max` points.
 */
export function downsample(points: readonly Pt[], from: number, to: number, max: number, peakIndex: number): Pt[] {
  if (points.length <= max) return [...points];
  const span = Math.max(1, to - from);
  for (let buckets = max; buckets >= 1; buckets--) {
    const keep = new Set<number>([0, points.length - 1, peakIndex]);
    const lastOfBucket = new Map<number, number>();
    points.forEach((p, i) => {
      const b = Math.min(buckets - 1, Math.max(0, Math.floor(((p.t - from) / span) * buckets)));
      lastOfBucket.set(b, i);
    });
    for (const i of lastOfBucket.values()) keep.add(i);
    if (keep.size <= max) return [...keep].sort((a, b) => a - b).map((i) => points[i]!);
  }
  // Unreachable for max >= 3 (one bucket + first + peak + last); keep the three anchors.
  return [...new Set([0, peakIndex, points.length - 1])].sort((a, b) => a - b).map((i) => points[i]!);
}

/** §8.14 series for one pool. */
export function buildRatingHistory(input: RatingHistoryInput): RatingHistory {
  const days = input.windowDays ?? RATING_HISTORY_WINDOW_DAYS;
  const max = input.maxPoints ?? RATING_HISTORY_POINTS;
  const to = input.now.getTime();
  const from = to - days * DAY_MS;
  const rows = input.rows.filter((r) => r.endedAt.getTime() > from && r.endedAt.getTime() <= to);

  if (rows.length === 0) {
    return { pool: input.pool, points: [], first: null, last: null, peak: null, peakAt: null, delta: null, aria: ratingHistoryAria(input.pool, null, null, null, days) };
  }

  const earliest = rows[0]!;
  const startValue = earliest.ratingBefore ?? input.carryOver?.rating ?? null;
  const pts: Pt[] = [];
  if (startValue !== null) {
    // The series starts at the window's left edge when the rating existed before it, else at the first game.
    const t = input.carryOver ? from : earliest.endedAt.getTime();
    pts.push({ t, r: startValue });
  }
  for (const row of rows) pts.push({ t: row.endedAt.getTime(), r: row.ratingAfter });

  // Peak over the full series, before downsampling; the latest instant wins a tie (the board marks the newest high).
  let peakIndex = 0;
  pts.forEach((p, i) => {
    if (p.r >= pts[peakIndex]!.r) peakIndex = i;
  });
  const peak = pts[peakIndex]!;
  const first = pts[0]!.r;
  const last = pts[pts.length - 1]!.r;
  const kept = downsample(pts, from, to, max, peakIndex);

  return {
    pool: input.pool,
    points: kept.map((p) => [Math.floor(p.t / 1000), p.r] as [number, number]),
    first,
    last,
    peak: peak.r,
    peakAt: new Date(peak.t).toISOString(),
    delta: last - first,
    aria: ratingHistoryAria(input.pool, first, last, peak.r, days),
  };
}

/** Tie order of the headline pool: blitz > rapid > bullet, then the rest. */
export const HEADLINE_POOL_ORDER: readonly Pool[] = ["blitz", "rapid", "bullet", "classical", "daily"];

/** The pool with the most rated games in the window (ties by `HEADLINE_POOL_ORDER`); null when there are none. */
export function headlinePool(ratedGames: Partial<Record<Pool, number>>): Pool | null {
  let best: Pool | null = null;
  let bestN = 0;
  for (const pool of HEADLINE_POOL_ORDER) {
    const n = ratedGames[pool] ?? 0;
    if (n > bestN) {
      best = pool;
      bestN = n;
    }
  }
  return best;
}

export interface HeadlineRating {
  /** "Blitz", or the provider ("Chess.com") when only a linked rating exists. */
  label: string;
  rating: number;
  provisional: boolean;
  source: "replay" | "chesscom" | "lichess";
}

const POOL_LABEL: Record<string, string> = { bullet: "Bullet", blitz: "Blitz", rapid: "Rapid", classical: "Classical", daily: "Daily" };
const PROVIDER_LABEL = { chesscom: "Chess.com", lichess: "Lichess" } as const;

/**
 * §8.14 headline: the Replay rating of the headline pool (provisional below 5 games); with no Replay rating at all,
 * the first linked account's rating for that pool (or any pool) labelled with the provider (§14 Q5).
 */
export function headlineRating(input: {
  /** Rated games per pool in the 90-day window. */
  ratedGames90d: Partial<Record<Pool, number>>;
  /** `player_ratings` rows: current rating and all-time games per pool. */
  ratings: Partial<Record<Pool, { rating: number; games: number }>>;
  /** Linked accounts' ratings per pool (`linked_accounts.ratings`). */
  linked?: readonly { provider: "chesscom" | "lichess"; ratings: Partial<Record<Pool, number | null>> }[];
}): HeadlineRating | null {
  const pool = headlinePool(input.ratedGames90d) ?? HEADLINE_POOL_ORDER.find((p) => input.ratings[p]) ?? null;
  if (pool && input.ratings[pool]) {
    const r = input.ratings[pool]!;
    return { label: POOL_LABEL[pool] ?? pool, rating: r.rating, provisional: r.games < PROVISIONAL_GAMES, source: "replay" };
  }
  for (const account of input.linked ?? []) {
    const order = pool ? [pool, ...HEADLINE_POOL_ORDER.filter((p) => p !== pool)] : HEADLINE_POOL_ORDER;
    for (const p of order) {
      const rating = account.ratings[p];
      if (typeof rating === "number") {
        return { label: PROVIDER_LABEL[account.provider], rating, provisional: false, source: account.provider };
      }
    }
  }
  return null;
}

/** "BLITZ 1184", "BLITZ 1184?", "CHESS.COM 1179" (the header meta line). */
export function headlineText(h: HeadlineRating): string {
  return `${h.label.toUpperCase()} ${h.rating}${h.provisional ? "?" : ""}`;
}
