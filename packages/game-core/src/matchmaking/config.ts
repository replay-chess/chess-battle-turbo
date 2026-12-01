// Matchmaking constants (phase-09 plan 8.2.1). `real` is production; `fast` is P2's TIMING_PROFILE=fast (APP_ENV=test
// only, testing X5): widen and merge at 2 s, time out at 6 s, a 1 s countdown and a 3 s join window.

export interface QueueConfig {
  /** ± rating range before `WIDEN_AT_MS`. */
  RANGE_TIGHT: number;
  /** ± rating range from `WIDEN_AT_MS`. */
  RANGE_WIDE: number;
  WIDEN_AT_MS: number;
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
  RANGE_WIDE: 200,
  WIDEN_AT_MS: 20_000,
  MERGE_PRESETS_AT_MS: 20_000,
  TIMEOUT_MS: 60_000,
  TICK_MS: 1_000,
  DISCONNECT_GRACE_MS: 3_000,
  RECENT_OPPONENT_MS: 60_000,
  JOIN_RATE: Object.freeze({ count: 1, windowMs: 2_000 }),
  ABORT_LIMIT: Object.freeze({ count: 3, windowMs: 600_000, cooldownMs: 300_000 }),
  MATCH_COUNTDOWN_MS: 3_000,
  ONLINE_JOIN_WINDOW_MS: 15_000,
  CREATE_RETRIES: 3,
  SINCE_MAX_AGE_MS: 70_000,
  CREATE_BUDGET_MS: 8_000,
  IDENTITY_RECHECK_MS: 30_000,
});

export const QUEUE_CONFIG_FAST: Readonly<QueueConfig> = Object.freeze({
  ...QUEUE_CONFIG_REAL,
  WIDEN_AT_MS: 2_000,
  MERGE_PRESETS_AT_MS: 2_000,
  TIMEOUT_MS: 6_000,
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
