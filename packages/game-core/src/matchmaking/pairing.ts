// The pairing tick (phase-09 plan 8.2.4), per non-empty bucket and once per join. Pure: it returns effects and never
// mutates the entries (the socket marks `widenedSent` / `pairing` and removes entries). O(n²) per bucket; buckets hold
// a handful of entries (n < 50 → < 0.2 ms).
//
// 1. Timeouts and one widening notice per step of the range. 2. Oldest first, each live entry takes its best partner:
// the same preset before a merged one, then the closest rating, then the longest wait. A pair needs the gap within the
// range of EITHER player (fix-r25, owner 2026-12-31: the longer waiter's range decides, so a newcomer pairs at once
// with someone who has waited long enough to accept the gap), compatible colours, merging allowed for different
// presets (both waited MERGE_PRESETS_AT_MS; the older entry's preset is used), not a recent opponent while either is
// still in the tight range, and no block.

import type { QueueConfig } from "./config";
import { colorsCompatible } from "./colors";
import type { PairingEntry, RatingRange, TickDeps, TickEffect } from "./types";

export function tick<E extends PairingEntry>(
  bucket: readonly E[],
  now: number,
  cfg: Readonly<QueueConfig>,
  deps: TickDeps<E>,
): TickEffect<E>[] {
  const waited = (e: E) => now - e.joinedAt;
  const range = (e: E) => plusMinusFor(waited(e), cfg);
  const canMerge = (e: E) => cfg.MERGE_PRESETS_AT_MS !== null && waited(e) >= cfg.MERGE_PRESETS_AT_MS;
  const out: TickEffect<E>[] = [];
  for (const e of bucket) {
    if (waited(e) >= cfg.TIMEOUT_MS) out.push({ kind: "timeout", e, searchedMs: waited(e) });
    else {
      const step = widenStepFor(waited(e), cfg);
      if (step > (e.widenStep ?? (e.widenedSent ? 1 : 0))) {
        const any = step > limitedSteps(cfg);
        out.push({ kind: "widened", e, range: shownPlusMinus(step, cfg), step, any, merged: canMerge(e) });
      }
    }
  }
  const live = bucket
    .filter((e) => e.connected && !e.pairing && waited(e) < cfg.TIMEOUT_MS)
    .sort((a, b) => a.joinedAt - b.joinedAt);
  const taken = new Set<string>();
  /** Entries whose only compatible opponents this tick were held back as recent opponents: when they are free. */
  const heldUntil = new Map<E, number>();
  for (const a of live) {
    if (taken.has(a.userRef)) continue;
    let best: { b: E; gap: number; same: boolean } | null = null;
    let held: number | null = null;
    for (const b of live) {
      if (b.userRef === a.userRef || taken.has(b.userRef)) continue;
      const same = a.preset === b.preset;
      if (!same && !(canMerge(a) && canMerge(b))) continue;
      if (!colorsCompatible(a.color, b.color)) continue;
      const gap = Math.abs(a.rating - b.rating);
      if (gap > Math.max(range(a), range(b))) continue;
      const last = deps.recentlyPlayed(a, b);
      if (last !== null && last < cfg.RECENT_OPPONENT_MS && (waited(a) < cfg.WIDEN_AT_MS || waited(b) < cfg.WIDEN_AT_MS)) {
        // Free again once both have waited WIDEN_AT_MS, or once the pair's RECENT_OPPONENT_MS has run out.
        if (!deps.isBlocked(a, b)) {
          const free = Math.min(now + (cfg.RECENT_OPPONENT_MS - last), Math.max(a.joinedAt, b.joinedAt) + cfg.WIDEN_AT_MS);
          held = held === null ? free : Math.min(held, free);
        }
        continue;
      }
      if (deps.isBlocked(a, b)) continue;
      const better =
        !best ||
        (same && !best.same) ||
        (same === best.same && (gap < best.gap || (gap === best.gap && b.joinedAt < best.b.joinedAt)));
      if (better) best = { b, gap, same };
    }
    if (best) {
      taken.add(a.userRef);
      taken.add(best.b.userRef);
      out.push({ kind: "pair", a, b: best.b, preset: a.preset, merged: !best.same });
    } else if (held !== null) heldUntil.set(a, held);
  }
  // fix-r5 F14: say so once per search, to an entry still unpaired this tick.
  for (const [e, until] of heldUntil) if (!taken.has(e.userRef) && !e.heldSent) out.push({ kind: "held", e, until });
  return out;
}

/** How many widening steps have a limited range (real: 4, at 20, 30, 40 and 50 s); the next one is "any rating". */
function limitedSteps(cfg: Readonly<QueueConfig>): number {
  if (cfg.RANGE_ANY_AT_MS <= cfg.WIDEN_AT_MS) return 0;
  if (cfg.RANGE_STEP_MS <= 0) return 1;
  return Math.ceil((cfg.RANGE_ANY_AT_MS - cfg.WIDEN_AT_MS) / cfg.RANGE_STEP_MS);
}

/** The ± value shown for a step: the last limited one once the range is unlimited. */
function shownPlusMinus(step: number, cfg: Readonly<QueueConfig>): number {
  return cfg.RANGE_TIGHT + Math.min(step, limitedSteps(cfg)) * cfg.RANGE_STEP;
}

/**
 * The widening step of a wait: 0 in the tight range, 1 from WIDEN_AT_MS, one more every RANGE_STEP_MS, and one past
 * the limited steps from RANGE_ANY_AT_MS (any rating). Real: 0, 1 (20 s), 2 (30 s), 3 (40 s), 4 (50 s), 5 (60 s).
 */
export function widenStepFor(waitedMs: number, cfg: Readonly<QueueConfig>): number {
  if (waitedMs < cfg.WIDEN_AT_MS) return 0;
  const limited = limitedSteps(cfg);
  if (waitedMs >= cfg.RANGE_ANY_AT_MS) return limited + 1;
  if (cfg.RANGE_STEP_MS <= 0) return 1;
  return Math.min(limited, 1 + Math.floor((waitedMs - cfg.WIDEN_AT_MS) / cfg.RANGE_STEP_MS));
}

/** The ± range the pairing uses after `waitedMs`; `Infinity` once any rating is accepted. */
export function plusMinusFor(waitedMs: number, cfg: Readonly<QueueConfig>): number {
  const step = widenStepFor(waitedMs, cfg);
  return step > limitedSteps(cfg) ? Number.POSITIVE_INFINITY : cfg.RANGE_TIGHT + step * cfg.RANGE_STEP;
}

/** The bounds of the wire's rating (contracts `QueueRange`): a low or high rating never sends a window outside them. */
const RATING_MIN = 0;
const RATING_MAX = 4_000;

/**
 * The range of an entry that has waited `waitedMs`, as the join ack and `queue:status` show it ("1084–1284 · ±100").
 * Once unlimited it carries `any: true` and keeps the last limited window (see `RatingRange.any`).
 */
export function rangeFor(rating: number, waitedMs: number, cfg: Readonly<QueueConfig>): RatingRange {
  const step = widenStepFor(waitedMs, cfg);
  const plusMinus = shownPlusMinus(step, cfg);
  const r = Math.round(rating);
  const range: RatingRange = {
    min: Math.min(RATING_MAX, Math.max(RATING_MIN, r - plusMinus)),
    max: Math.min(RATING_MAX, Math.max(RATING_MIN, r + plusMinus)),
    plusMinus,
  };
  if (step > limitedSteps(cfg)) range.any = true;
  return range;
}

/** The join ack's timestamps for an entry that joined at `joinedAt`. */
export function queueTimes(joinedAt: number, cfg: Readonly<QueueConfig>): {
  widenAt: number;
  mergeAt: number | null;
  timeoutAt: number;
} {
  return {
    widenAt: joinedAt + cfg.WIDEN_AT_MS,
    mergeAt: cfg.MERGE_PRESETS_AT_MS === null ? null : joinedAt + cfg.MERGE_PRESETS_AT_MS,
    timeoutAt: joinedAt + cfg.TIMEOUT_MS,
  };
}
