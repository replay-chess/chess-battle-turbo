// Server timings (phase-02 plan 7.9, 8.20). `real` uses the plan constants (optionally tuned through env);
// `fast` is the TIMING_PROFILE test hook (testing X5, X12): study, first move, reconnect grace, rematch TTL, the
// restore resume wait and the post-boot per-IP handshake grace shrink to 2–5 s, so e2e specs (fixture socket server on
// :3102) see real server deadlines without waiting 30 s. `loadEnv` already refused `fast` outside APP_ENV=test.
import { DEFAULT_MACHINE_CONFIG, type MachineConfig } from "@repo/game-core";
import { queueConfigFor, type QueueConfig } from "@repo/game-core/matchmaking/config";
import {
  CHECKPOINT_MAX_AGE_MS,
  CHECKPOINT_PLIES,
  IP_GUARD_BOOT_GRACE_MS,
  POST_GAME_RETENTION_MS,
  SPECTATORS_UPDATE_MIN_MS,
  WAITING_RETENTION_MS,
} from "@repo/contracts/socket/limits";
import { TOURNAMENT_ENV_DEFAULTS, type ServerEnv } from "./env";

export interface Timing {
  profile: "real" | "fast";
  /** Handed to every `reduce()` call. */
  machine: MachineConfig;
  /** Ended sessions stay this long for late joins and rematch (plan 7.6 eviction). */
  postGameRetentionMs: number;
  /** Waiting sessions with no player socket are evicted after this long. */
  waitingRetentionMs: number;
  /** Eviction sweep cadence (memory only, no DB). */
  evictEveryMs: number;
  /** The per-IP handshake guard is off this long after boot. */
  ipGuardBootGraceMs: number;
  /** `spectators:update` at most once per this interval per game. */
  spectatorsUpdateMinMs: number;
  checkpointPlies: number;
  checkpointMaxAgeMs: number;
  /**
   * P9 matchmaking constants (phase-09 plan 8.2.1, 7.9): `fast` widens and merges at 2 s, times out at 6 s, counts down
   * 1 s and gives a 3 s join window (testing X5). There are no separate QUEUE_* env overrides.
   */
  queue: Readonly<QueueConfig>;
  /** P12 arena timers (phase-12 plan §7.8, §8.2, §8.5, §8.12; `fast`: testing X5, plan §7.12 TIMING_PROFILE row). */
  tournament: TournamentTiming;
}

export interface TournamentTiming {
  /** The pairing tick (TOURNAMENT_PAIR_TICK_MS). */
  pairTickMs: number;
  /** Pairs per INT-10 call (TOURNAMENT_PAIR_BATCH). */
  pairBatch: number;
  /** A search survives the searcher's last socket this long (TOURNAMENT_POOL_GRACE_MS; fast: 2 s). */
  poolGraceMs: number;
  /** The schedule re-sync (TOURNAMENT_RESYNC_MS). */
  resyncMs: number;
  /** The participants' toast before the start (plan D12-10: T−5 min; fast: 5 s). */
  startingSoonBeforeMs: number;
  /** `tournament:ending_soon` before `endsAt` (plan §7.7: 120 s; fast: 2 s). */
  endingSoonBeforeMs: number;
  /** The match card's countdown before the client opens the game (`studyStartsAt`; 5 s; fast: 1 s). */
  matchedNavMs: number;
  /** A finish block that skips a version waits this long for the missing one, then the mirror reloads (§8.5). */
  gapWaitMs: number;
  /** The top board emits at most once per this interval per arena (§8.12). */
  topBoardMinMs: number;
  /** INT-9/10/11 retries: 1, 2, 4 … `retryMaxMs` (plan §7.4). */
  retryBaseMs: number;
  retryMaxMs: number;
}

/** The plan's arena timings (`real`), with the env's tuning values. */
function tournamentTiming(env: Partial<Pick<ServerEnv, "tournaments">>, fast: boolean): TournamentTiming {
  const t = env.tournaments ?? { engine: false, ...TOURNAMENT_ENV_DEFAULTS };
  return {
    pairTickMs: t.pairTickMs,
    pairBatch: t.pairBatch,
    poolGraceMs: fast ? 2_000 : t.poolGraceMs,
    resyncMs: t.resyncMs,
    startingSoonBeforeMs: fast ? 5_000 : 5 * 60_000,
    endingSoonBeforeMs: fast ? 2_000 : 120_000,
    matchedNavMs: fast ? 1_000 : 5_000,
    gapWaitMs: 300,
    topBoardMinMs: 1_000,
    retryBaseMs: fast ? 250 : 1_000,
    retryMaxMs: fast ? 4_000 : 60_000,
  };
}

/** The fast profile: every timer the plan names in 7.9, scaled to a few seconds. */
const FAST = {
  studyScale: 0.1, // 30 s → 3 s
  firstMoveMs: 3_000,
  graceMs: 3_000,
  graceFlappingMs: 2_000,
  rematchMs: 3_000,
  resumeMaxWaitMs: 5_000,
  ipGuardBootGraceMs: 2_000,
  postGameRetentionMs: 5_000,
  waitingRetentionMs: 20_000,
  evictEveryMs: 1_000,
} as const;

export function timingFor(env: Pick<ServerEnv, "timingProfile" | "overrides"> & Partial<Pick<ServerEnv, "tournaments">>): Timing {
  const o = env.overrides;
  if (env.timingProfile === "fast") {
    return {
      profile: "fast",
      machine: {
        ...DEFAULT_MACHINE_CONFIG,
        studyScale: FAST.studyScale,
        firstMoveMs: FAST.firstMoveMs,
        graceMs: FAST.graceMs,
        graceFlappingMs: FAST.graceFlappingMs,
        rematchMs: FAST.rematchMs,
        // fix-r6: offers are refused once the ended session would be evicted.
        rematchWindowMs: FAST.postGameRetentionMs,
        resumeMaxWaitMs: FAST.resumeMaxWaitMs,
      },
      postGameRetentionMs: FAST.postGameRetentionMs,
      waitingRetentionMs: FAST.waitingRetentionMs,
      evictEveryMs: FAST.evictEveryMs,
      ipGuardBootGraceMs: FAST.ipGuardBootGraceMs,
      spectatorsUpdateMinMs: 500,
      checkpointPlies: o.checkpointPlies ?? CHECKPOINT_PLIES,
      checkpointMaxAgeMs: o.checkpointMaxAgeMs ?? 2_000,
      queue: queueConfigFor("fast"),
      tournament: tournamentTiming(env, true),
    };
  }
  return {
    profile: "real",
    machine: {
      ...DEFAULT_MACHINE_CONFIG,
      ...(o.firstMoveMs !== undefined ? { firstMoveMs: o.firstMoveMs } : {}),
      ...(o.graceMs !== undefined ? { graceMs: o.graceMs } : {}),
      ...(o.rematchMs !== undefined ? { rematchMs: o.rematchMs } : {}),
      ...(o.resumeMaxWaitMs !== undefined ? { resumeMaxWaitMs: o.resumeMaxWaitMs } : {}),
      rematchWindowMs: POST_GAME_RETENTION_MS,
    },
    postGameRetentionMs: POST_GAME_RETENTION_MS,
    waitingRetentionMs: WAITING_RETENTION_MS,
    evictEveryMs: 60_000,
    ipGuardBootGraceMs: IP_GUARD_BOOT_GRACE_MS,
    spectatorsUpdateMinMs: SPECTATORS_UPDATE_MIN_MS,
    checkpointPlies: o.checkpointPlies ?? CHECKPOINT_PLIES,
    checkpointMaxAgeMs: o.checkpointMaxAgeMs ?? CHECKPOINT_MAX_AGE_MS,
    queue: queueConfigFor("real"),
    tournament: tournamentTiming(env, false),
  };
}
