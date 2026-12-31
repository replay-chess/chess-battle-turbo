// Matchmaking constants (phase-09 plan 8.2.1). `real` is production; `fast` is P2's TIMING_PROFILE=fast (APP_ENV=test
// only, testing X5): the same schedule at a tenth of the time (widen and merge at 2 s, a step every 1 s, any rating at
// 6 s, time out at 12 s), a 1 s countdown and a 3 s join window.
//
// The rating range of a search (fix-r25, owner 2026-12-31): ±RANGE_TIGHT until WIDEN_AT_MS; from then on RANGE_STEP
// more at WIDEN_AT_MS and again every RANGE_STEP_MS; any rating from RANGE_ANY_AT_MS; the search ends at TIMEOUT_MS.
// Real: ±100 (0–20 s), ±200 (20–30 s), ±300 (30–40 s), ±400 (40–50 s), ±500 (50–60 s), any rating (60–120 s).

export interface QueueConfig {
  /** ± rating range before `WIDEN_AT_MS`. */
  RANGE_TIGHT: number;
  /** The first widening (the recent-opponent rule and the preset merge key off it too). */
  WIDEN_AT_MS: number;
  /** Added to the range at `WIDEN_AT_MS` and again every `RANGE_STEP_MS` after it. */
  RANGE_STEP: number;
  RANGE_STEP_MS: number;
  /** From this wait on the range is unlimited (any rating). */
  RANGE_ANY_AT_MS: number;
  /** Different presets of the same group pair once both have waited this long; null switches merging off (D20). */
  MERGE_PRESETS_AT_MS: number | null;
  TIMEOUT_MS: number;
  /** The tick runs this often, only while a bucket is non-empty (and once per join). */
  TICK_MS: number;
  /** A disconnected entry is kept this long (a reload keeps the place). */
  DISCONNECT_GRACE_MS: number;
  /** The last opponent is skipped for this long after a game, while either player is still in the tight range. */
  RECENT_OPPONENT_MS: number;
  /** One `queue:join` per this window per user. */
  JOIN_RATE: { count: number; windowMs: number };
  /** `count` aborts or no-shows within `windowMs` → the queue is refused for `cooldownMs`. */
  ABORT_LIMIT: { count: number; windowMs: number; cooldownMs: number };
  /** `startsAt` = match time + this ("Study phase starts in 3"). */
  MATCH_COUNTDOWN_MS: number;
  /** A player missing at `startsAt` + this ends the game aborted (`no_show`). */
  ONLINE_JOIN_WINDOW_MS: number;
  /** Failed creations for the same pair before both get `error`. */
  CREATE_RETRIES: number;
  /** `queue:join` honours `since` (the original `joinedAt`) when it is at most this old and the bucket is unchanged. */
  SINCE_MAX_AGE_MS: number;
  /** Creation budget per attempt (`createMatchedGame`). */
  CREATE_BUDGET_MS: number;
  /**
   * A member with no stored row in the searched pool is read again (identity read) once the last read is this old: a
   * seed row written since (account link, onboarding Level) is what the next game pairs and rates from.
   */
  IDENTITY_RECHECK_MS: number;
}

export const QUEUE_CONFIG_REAL: Readonly<QueueConfig> = Object.freeze({
  RANGE_TIGHT: 100,
  WIDEN_AT_MS: 20_000,
  RANGE_STEP: 100,
  RANGE_STEP_MS: 10_000,
  RANGE_ANY_AT_MS: 60_000,
  MERGE_PRESETS_AT_MS: 20_000,
  TIMEOUT_MS: 120_000,
  TICK_MS: 1_000,
  DISCONNECT_GRACE_MS: 3_000,
  RECENT_OPPONENT_MS: 60_000,
  JOIN_RATE: Object.freeze({ count: 1, windowMs: 2_000 }),
  ABORT_LIMIT: Object.freeze({ count: 3, windowMs: 600_000, cooldownMs: 300_000 }),
  MATCH_COUNTDOWN_MS: 3_000,
  ONLINE_JOIN_WINDOW_MS: 15_000,
  CREATE_RETRIES: 3,
  SINCE_MAX_AGE_MS: 130_000,
  CREATE_BUDGET_MS: 8_000,
  IDENTITY_RECHECK_MS: 30_000,
});

export const QUEUE_CONFIG_FAST: Readonly<QueueConfig> = Object.freeze({
  ...QUEUE_CONFIG_REAL,
  WIDEN_AT_MS: 2_000,
  RANGE_STEP_MS: 1_000,
  RANGE_ANY_AT_MS: 6_000,
  MERGE_PRESETS_AT_MS: 2_000,
  TIMEOUT_MS: 12_000,
  TICK_MS: 250,
  DISCONNECT_GRACE_MS: 1_000,
  RECENT_OPPONENT_MS: 6_000,
  MATCH_COUNTDOWN_MS: 1_000,
  ONLINE_JOIN_WINDOW_MS: 3_000,
  IDENTITY_RECHECK_MS: 10_000,
});

/** The config of a timing profile (P2's `TIMING_PROFILE`). */
export function queueConfigFor(profile: "real" | "fast"): Readonly<QueueConfig> {
  return profile === "fast" ? QUEUE_CONFIG_FAST : QUEUE_CONFIG_REAL;
}

/** The same config with preset merging switched off (owner decision D20 = off). */
export function withoutMerging(cfg: Readonly<QueueConfig>): Readonly<QueueConfig> {
  return Object.freeze({ ...cfg, MERGE_PRESETS_AT_MS: null });
}
