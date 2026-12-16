// The pairing tick (phase-09 plan 8.2.4), per non-empty bucket and once per join. Pure: it returns effects and never
// mutates the entries (the socket marks `widenedSent` / `pairing` and removes entries). O(n²) per bucket; buckets hold
// a handful of entries (n < 50 → < 0.2 ms).
//
// 1. Timeouts and the one-time widening notice. 2. Oldest first, each live entry takes its best partner: the same
// preset before a merged one, then the closest rating, then the longest wait. A pair needs mutual acceptance (the gap
// within both players' ranges), compatible colours, merging allowed for different presets (both waited
// MERGE_PRESETS_AT_MS; the older entry's preset is used), not a recent opponent while either is still in the tight
// range, and no block.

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
  const range = (e: E) => (waited(e) < cfg.WIDEN_AT_MS ? cfg.RANGE_TIGHT : cfg.RANGE_WIDE);
  const canMerge = (e: E) => cfg.MERGE_PRESETS_AT_MS !== null && waited(e) >= cfg.MERGE_PRESETS_AT_MS;
  const out: TickEffect<E>[] = [];
  for (const e of bucket) {
    if (waited(e) >= cfg.TIMEOUT_MS) out.push({ kind: "timeout", e, searchedMs: waited(e) });
    else if (!e.widenedSent && waited(e) >= cfg.WIDEN_AT_MS) {
      out.push({ kind: "widened", e, range: cfg.RANGE_WIDE, merged: canMerge(e) });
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
      if (gap > Math.min(range(a), range(b))) continue;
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

/** The ± range of an entry that has waited `waitedMs` (the join ack's "1084–1284 · ±100"). */
export function rangeFor(rating: number, waitedMs: number, cfg: Readonly<QueueConfig>): RatingRange {
  const plusMinus = waitedMs < cfg.WIDEN_AT_MS ? cfg.RANGE_TIGHT : cfg.RANGE_WIDE;
  const r = Math.round(rating);
  return { min: r - plusMinus, max: r + plusMinus, plusMinus };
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
