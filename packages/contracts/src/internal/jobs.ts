// Job queue contracts (phase-03 plan §6.6, §7.6, §7.7; P3-D7, P3-D26). Dependency-free apart from zod, so the web,
// the socket server, `@repo/db` (DB/src/jobs.ts re-exports JOB_PRIORITY) and the analysis worker share one copy.
//
// Priority: higher runs first (the claim index is `priority DESC, "fairSeq", "runAt"`). Code never writes a priority
// as a number literal: it names one of JOB_PRIORITY (an ESLint rule bans `priority: <digit>` outside this file).
// Later phases add names here, never literals elsewhere.
import { z } from "zod";

export const JOB_PRIORITY = {
  USER_OPENED: 100,
  IMPORT_SYNC_MANUAL: 100,
  GAME_ENDED: 80,
  IMPORT_SYNC_INITIAL: 60,
  REVIEW_BATCH: 60,
  IMPORT_NEWEST: 50,
  WEAKNESS: 20,
  IMPORT_PURGE: 20,
  IMPORT_SYNC_DAILY: 15,
  BACKLOG: 10,
  HOUSEKEEPING: 0,
  // P10 (phase-10 plan §6.1, §7.8). ACCOUNT_SYNC: the member-email push to the payment provider's customer
  // (JobKind BILLING_CUSTOMER_SYNC, provider-neutral since the billing provider move).
  ACCOUNT_PURGE: 90,
  EXPORT_BUILD: 70,
  PAUSE_EDGE: 60,
  NOTIFY: 30,
  ACCOUNT_SYNC: 20,
  MILESTONES: 10,
} as const;
export type JobPriorityName = keyof typeof JOB_PRIORITY;
export type JobPriority = (typeof JOB_PRIORITY)[JobPriorityName];

/** Per-game `analysis:progress` / `writing` / `done` / `failed` frames stream only at or above this (P3-D26). */
export const PROGRESS_BAND_MIN = JOB_PRIORITY.GAME_ENDED;

/** The two realtime bands: per-game frames (`80+`), or one coalesced `analysis:batch` per user (`<80`). */
export const PRIORITY_BANDS = ["80+", "<80"] as const;
export type PriorityBand = (typeof PRIORITY_BANDS)[number];

/** The band of a priority (telemetry tag `band`, the `/internal/metrics` queue gauges). */
export function bandOf(priority: number): PriorityBand {
  return priority >= PROGRESS_BAND_MIN ? "80+" : "<80";
}

/** Does a job stream per-game events? A watched game (kick `watch`, 10 min) streams whatever its band. */
export function streamsProgress(priority: number, watched: boolean): boolean {
  return watched || priority >= PROGRESS_BAND_MIN;
}

// ── Kinds and statuses (DB enums JobKind / JobStatus, M3) ───────────────────────────────────────────────────────
/** Every `JobKind` value M3 creates. P3 writes only P3_JOB_KINDS; the rest are reserved for later phases. */
export const JOB_KINDS = [
  "ANALYZE_GAME",
  "REVIEW_TEXT",
  "LEGEND_COMPARE",
  "IMPORT_SYNC",
  "IMPORT_PURGE",
  "RECOMPUTE_WEAKNESS",
  "EXPORT_BUILD",
  "ACCOUNT_PURGE",
  // Retired by the billing provider move (the previous provider's email sync; its DB label keeps M3's spelling through
  // schema.prisma's `@map`). Never written; queued rows were moved to BILLING_CUSTOMER_SYNC by migration
  // 20261223100200_billing_job_kind_requeue. RETIRED_JOB_KINDS below.
  "RETIRED_CUSTOMER_SYNC",
  "HOUSEKEEPING",
  // P5 (phase-05 plan §6.6 m5a): the Mistake Bank backfill / re-extraction. Its own migration file (an enum value
  // cannot be used in the transaction that adds it), and two releases: N knows the value, N+1 writes it.
  "EXTRACT_MISTAKES",
  // P10 (phase-10 plan §6.1 m10a): six values in their own migration file (20261202100000_m10a_job_kinds).
  "MILESTONES_EVALUATE",
  "NOTIFY_DISPATCH",
  "NOTIFY_REMINDERS",
  "NOTIFY_WEEKLY",
  "MEMBERSHIP_PAUSE_EDGE",
  "R2_SWEEP",
  // P13 (phase-13 plan §6.1 m13a): the nightly backup, its own migration file (20261216100000_m13a_jobkind_backup).
  "BACKUP",
  // The billing provider move (20261223100100_billing_job_kind): the provider-neutral member-email sync.
  "BILLING_CUSTOMER_SYNC",
] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export const JobKindSchema = z.enum(JOB_KINDS);

/** The kinds the P3 worker claims and runs. */
export const P3_JOB_KINDS = ["ANALYZE_GAME", "LEGEND_COMPARE", "HOUSEKEEPING"] as const satisfies readonly JobKind[];
export type P3JobKind = (typeof P3_JOB_KINDS)[number];

/**
 * The kinds P4 adds to the worker (phase-04 plan §7.7.1, D4-02): both run on the I/O lane (concurrency 2), never on
 * the engine lane. Both values already exist in M3's `JobKind`, so P4 writes no enum migration.
 */
export const P4_JOB_KINDS = ["IMPORT_SYNC", "IMPORT_PURGE"] as const satisfies readonly JobKind[];
export type P4JobKind = (typeof P4_JOB_KINDS)[number];

/**
 * The kind P5 adds (phase-05 plan §7.6): EXTRACT_MISTAKES runs on the engine lane (line-extension searches) at
 * JOB_PRIORITY.BACKLOG, so live and opened games always go first. The worker's handler map is optional per kind, so
 * a build without the handler leaves the rows queued for the build that has one.
 */
export const P5_JOB_KINDS = ["EXTRACT_MISTAKES"] as const satisfies readonly JobKind[];
export type P5JobKind = (typeof P5_JOB_KINDS)[number];

/**
 * The kind P6 makes runnable (phase-06 plan §7.4; interface check §0.5): RECOMPUTE_WEAKNESS is already in M3's
 * `JobKind` (no m6a migration). It runs on P4's I/O lane (CPU only, no engine), one coalescing row per member
 * (`weaknessDedupeKey`). A build without the handler leaves the rows queued for the build that has one.
 */
export const P6_JOB_KINDS = ["RECOMPUTE_WEAKNESS"] as const satisfies readonly JobKind[];
export type P6JobKind = (typeof P6_JOB_KINDS)[number];

/**
 * The kind P7 runs (phase-07 plan §7.8, D24): REVIEW_TEXT writes the LLM review text of one member side on the worker's
 * I/O lane (an OpenRouter call, never Stockfish), so it never waits behind an analysis. The value exists since M3.
 */
export const P7_JOB_KINDS = ["REVIEW_TEXT"] as const satisfies readonly JobKind[];
export type P7JobKind = (typeof P7_JOB_KINDS)[number];

/**
 * The kinds P10 runs (phase-10 plan §7.8), all on the I/O lane, registered by the worker's `deps.account` group. Two
 * exist since M3 (EXPORT_BUILD, ACCOUNT_PURGE), six come with m10a, BILLING_CUSTOMER_SYNC with the billing provider
 * move (it replaces M3's provider-specific sync, RETIRED_JOB_KINDS). Producers write them only for
 * members with `account-v3` on, so with the flag off no row of these kinds exists to claim.
 */
export const P10_JOB_KINDS = [
  "MILESTONES_EVALUATE",
  "NOTIFY_DISPATCH",
  "NOTIFY_REMINDERS",
  "NOTIFY_WEEKLY",
  "MEMBERSHIP_PAUSE_EDGE",
  "R2_SWEEP",
  "EXPORT_BUILD",
  "ACCOUNT_PURGE",
  "BILLING_CUSTOMER_SYNC",
] as const satisfies readonly JobKind[];
export type P10JobKind = (typeof P10_JOB_KINDS)[number];

/**
 * The kind P13 runs (phase-13 plan §6.1, §7.6): BACKUP, the nightly `pg_dump` → age → R2 copy, on the I/O lane at
 * JOB_PRIORITY.HOUSEKEEPING. Planned by the worker's `backup` recurring slice only with BACKUP_ENABLED (off on dev);
 * a manual row (`backup:manual:<ts>`, WEB/scripts/launch/seed-recurring.ts --backup-now) runs either way.
 */
export const P13_JOB_KINDS = ["BACKUP"] as const satisfies readonly JobKind[];
export type P13JobKind = (typeof P13_JOB_KINDS)[number];

/**
 * Kinds that are no longer written but may still sit queued from an older build: the worker registers the handler of
 * their replacement (RETIRED_CUSTOMER_SYNC → BILLING_CUSTOMER_SYNC's). Same payload, attempts and priority.
 */
export const RETIRED_JOB_KINDS = ["RETIRED_CUSTOMER_SYNC"] as const satisfies readonly JobKind[];
export type RetiredJobKind = (typeof RETIRED_JOB_KINDS)[number];

/**
 * Every kind a worker of this build runs (the engine lane's P3 and P5 kinds plus the I/O lane's P4, P6, P7 and P10 kinds).
 */
export const RUN_JOB_KINDS = [
  ...P3_JOB_KINDS,
  ...P4_JOB_KINDS,
  ...P5_JOB_KINDS,
  ...P6_JOB_KINDS,
  ...P7_JOB_KINDS,
  ...P10_JOB_KINDS,
  ...RETIRED_JOB_KINDS,
  ...P13_JOB_KINDS,
] as const;
export type RunJobKind = P3JobKind | P4JobKind | P5JobKind | P6JobKind | P7JobKind | P10JobKind | P13JobKind | RetiredJobKind;

export const JOB_STATUSES = ["QUEUED", "RUNNING", "DONE", "FAILED", "CANCELLED"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/**
 * `jobs."maxAttempts"` written at insert (§7.7): ANALYZE_GAME 4, LEGEND_COMPARE 3, HOUSEKEEPING 2; P4 (phase-04
 * §7.7.1) IMPORT_SYNC 5, IMPORT_PURGE 5; P5 EXTRACT_MISTAKES 3 (a deterministic re-run of stored analysis: a third
 * failure is a bug to look at, not a transient); P6 RECOMPUTE_WEAKNESS 3 (back-off 30 s / 2 min / 10 min, the
 * worker's BACKOFF_SEC; the upsert writes "maxAttempts" explicitly, the column default is 4).
 */
export const JOB_MAX_ATTEMPTS = {
  ANALYZE_GAME: 4,
  LEGEND_COMPARE: 3,
  HOUSEKEEPING: 2,
  IMPORT_SYNC: 5,
  IMPORT_PURGE: 5,
  EXTRACT_MISTAKES: 3,
  RECOMPUTE_WEAKNESS: 3,
  // P7 (phase-07 §7.8): the first try, then 30 s and 2 min (REVIEW_TEXT_BACKOFF_SEC); terminal → `textStatus` FALLBACK.
  REVIEW_TEXT: 3,
  // P10 (phase-10 plan §7.8 "Retries"). NOTIFY_DISPATCH retries per notification row (4 attempts on the row itself), so
  // the drain job gets 3 like the other notify kinds; ACCOUNT_PURGE retries per step with future-dated rows (10 each).
  MILESTONES_EVALUATE: 3,
  NOTIFY_DISPATCH: 3,
  NOTIFY_REMINDERS: 3,
  NOTIFY_WEEKLY: 3,
  MEMBERSHIP_PAUSE_EDGE: 5,
  R2_SWEEP: 2,
  EXPORT_BUILD: 3,
  ACCOUNT_PURGE: 10,
  // P13 (phase-13 plan §7.6): the first try and 3 retries at BACKUP_RETRY_SEC ("retry 2 of 3" in the admin feed).
  BACKUP: 4,
  BILLING_CUSTOMER_SYNC: 5,
  RETIRED_CUSTOMER_SYNC: 5,
} as const satisfies Record<RunJobKind, number>;

/**
 * P4 back-off per attempt (phase-04 §7.7.1, §8.11), seconds; the last entry repeats. IMPORT_SYNC honours a
 * provider `Retry-After` when it is longer. P3's kinds keep the worker's BACKOFF_SEC [30, 120, 600].
 */
export const IMPORT_BACKOFF_SEC = {
  IMPORT_SYNC: [60, 300, 900, 900],
  IMPORT_PURGE: [30, 120, 600],
} as const satisfies Record<P4JobKind, readonly number[]>;

/** P7 back-off per REVIEW_TEXT attempt (phase-07 §7.8), seconds: retried at 30 s and 2 min. */
export const REVIEW_TEXT_BACKOFF_SEC = [30, 120] as const;

/** P13 BACKUP retry delay (phase-13 plan §7.6: "3 at 15 min"); the handler writes its own failure with it. */
export const BACKUP_RETRY_SEC = 900;

/** Games under this many plies (and aborted games) are SKIPPED and get no job (§7.6); zod-free in http/plain.ts. */
export { ANALYSIS_MIN_PLIES } from "../http/plain";

// ── Dedupe keys (`jobs."dedupeKey"`, unique) ────────────────────────────────────────────────────────────────────
/** bigint ids travel as decimal strings. */
export const BigIntString = z.string().regex(/^[1-9][0-9]{0,18}$/);
export type BigIntString = z.infer<typeof BigIntString>;

/** A UTC calendar day, `yyyy-mm-dd`. */
export const IsoDay = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);

type Id = bigint | number | string;

/** `analyze:<gameId>`: one ANALYZE_GAME job per game, ever (a regrade resets the DONE row). */
export function analyzeDedupeKey(gameId: Id): string {
  return `analyze:${String(gameId)}`;
}

/** P6 FIX-2: the weakness lines refresh of one game (an ANALYZE_GAME row of its own, reason `weakness_lines`). */
export function weaknessLinesDedupeKey(gameId: Id): string {
  return `weaklines:${String(gameId)}`;
}

/** `legend:<gameId>:<userId>`: one LEGEND_COMPARE job per member side of a legend game. */
export function legendDedupeKey(gameId: Id, userId: Id): string {
  return `legend:${String(gameId)}:${String(userId)}`;
}

/**
 * `import:<linkedAccountId>`: the one reusable IMPORT_SYNC row per linked account (initial, manual, daily, retry;
 * the worker reschedules it for the next daily sync instead of finishing it, D4-27).
 */
export function importDedupeKey(linkedAccountId: Id): string {
  return `import:${String(linkedAccountId)}`;
}

/** `importpurge:<userId>:<provider>`: one IMPORT_PURGE row per member and provider (`chesscom` | `lichess`). */
export function importPurgeDedupeKey(userId: Id, provider: "CHESSCOM" | "LICHESS"): string {
  return `importpurge:${String(userId)}:${provider.toLowerCase()}`;
}

/**
 * The extraction rules' version (phase-05 plan §6.4, §7.6). `game_players."bankVersion"` holds the version a game side
 * was extracted with (0 = never); raising this re-extracts every analysed game through the backfill.
 */
export const EXTRACT_VERSION = 1;

/** `extract:<gameId>:<userId>:v<version>`: one EXTRACT_MISTAKES row per member side and extraction version. */
export function extractMistakesDedupeKey(gameId: Id, userId: Id, version: number = EXTRACT_VERSION): string {
  if (!Number.isInteger(version) || version < 1) throw new Error(`extractMistakesDedupeKey: bad version ${version}`);
  return `extract:${String(gameId)}:${String(userId)}:v${version}`;
}

/**
 * `extract:<gameId>:<userId>:v<version>:a<analysisVersion>`: the re-extraction an engine-free regrade queues (its key
 * moments may change, FIX-1), one per member side, extraction version and analysis version (a second regrade to the
 * same analysis version queues nothing more).
 */
export function regradeExtractDedupeKey(gameId: Id, userId: Id, analysisVersion: number, version: number = EXTRACT_VERSION): string {
  if (!Number.isInteger(analysisVersion) || analysisVersion < 1) throw new Error(`regradeExtractDedupeKey: bad analysis version ${analysisVersion}`);
  return `${extractMistakesDedupeKey(gameId, userId, version)}:a${analysisVersion}`;
}

/**
 * `weakness:<userId>`: the ONE RECOMPUTE_WEAKNESS row per member, ever (phase-06 plan §7.4.1). Every trigger
 * upserts it: a QUEUED row keeps its earliest runAt, a RUNNING row is flagged `rerun`, a finished row is re-armed
 * after the debounce. It also carries the durable TR-12 limit (`payload.userAt`).
 */
export function weaknessDedupeKey(userId: Id): string {
  const s = String(userId);
  if (!/^[1-9][0-9]{0,18}$/.test(s)) throw new Error(`weaknessDedupeKey: "${s}" is not a user id`);
  return `weakness:${s}`;
}

/**
 * The REVIEW_TEXT prompt version of this build (phase-07 §7.8, D16): the worker's frozen prompt
 * (apps/analysis-worker/src/prompts/review-system-v2.ts, `REVIEW_PROMPT_VERSION`) and the web's enqueue
 * (apps/web/lib/review/enqueue-review-text.ts) both read this one constant. Raise it with any change to that prompt.
 */
// 2: FIX-C (two-player test): the game facts' "ending" / "endedBy" and the rule on who ended the game.
// 3: FIX-C round 6: the summary says how the game ended; each line's material by prefix in the facts.
// 4: coach catalogue: the model picks claim ids (`ReviewTextV2` items) instead of writing chess prose; ask, plan and the
//    bank texts are P3/P5's templates.
// 5: Round 7: the summary is composed by the server (the ending, the decisive move and what it allowed, the member's
//    finest move, the counts); a field the model's answer does not render is composed by the server too, and no
//    template line is stored on the model path; the best decision is never a recapture or an only move.
// 6: Rounds 8-9: the decisive slot, the ending said once, the best decision fallback, phase lines; notes only with a
//    reason the board proves (no "moves the king to g7", no lone "gives check"); the member's worst moment in the
//    summary when it is not the decisive move; the eval words' table (words.ts); a server-composed job stores READY.
// 7: Round 10: the summary's worst moment is the archive headline's, the counts always close it, the decisive move's
//    one-move reply says what it allowed, no bare "moves the king to g7" note in the best decision, the phase that holds
//    a member drop of 25 Win% is never "solid" nor "gained ground"; an outdated text is rewritten by the server first.
// 8: Coach round 11: the archive headline names the game's deciding moment (the summary's decisive move) and is
//    rewritten with the text; a rewrite never replaces a shown verified summary that names a move with a counts-only one.
export const REVIEW_TEXT_PROMPT_VERSION = 8;

/**
 * `review_text:<gameId>:<color>:v<promptVersion>`: one REVIEW_TEXT row per game side and prompt version (phase-07
 * §7.8). A new prompt version writes the text again; the same version never queues twice (live end, page open and the
 * backfill all land on one row).
 */
export function reviewTextDedupeKey(gameId: Id, color: "w" | "b", promptVersion: number): string {
  if (!Number.isInteger(promptVersion) || promptVersion < 1) throw new Error(`reviewTextDedupeKey: bad prompt version ${promptVersion}`);
  if (color !== "w" && color !== "b") throw new Error(`reviewTextDedupeKey: bad color ${String(color)}`);
  return `review_text:${String(gameId)}:${color}:v${promptVersion}`;
}

/** `housekeeping:<yyyy-mm-dd>`: one HOUSEKEEPING row per UTC day, planned by DAILY_PLAN. */
export function housekeepingDedupeKey(day: string): string {
  if (!IsoDay.safeParse(day).success) throw new Error(`housekeepingDedupeKey: "${day}" is not yyyy-mm-dd`);
  return `housekeeping:${day}`;
}

/** P13 `backup:<yyyy-mm-dd>`: one scheduled BACKUP row per UTC day (P3's housekeeping format, phase-13 plan §7.6). */
export function backupDedupeKey(day: string): string {
  if (!IsoDay.safeParse(day).success) throw new Error(`backupDedupeKey: "${day}" is not yyyy-mm-dd`);
  return `backup:${day}`;
}

/** P13 `backup:manual:<yyyymmddThhmmssZ>`: a manual run (seed-recurring.ts --backup-now, interface check N9). */
export function manualBackupDedupeKey(at: Date): string {
  if (Number.isNaN(at.getTime())) throw new Error("manualBackupDedupeKey: invalid Date");
  return `backup:manual:${at.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

// ── Payloads (`jobs.payload`, versioned: an older worker releases a job whose `v` it cannot read) ──────────────
/**
 * The highest payload version this build reads, per kind. P6 FIX-3 (docs/decisions.md D-P6-FIX3-2): ANALYZE_GAME's
 * `weakness_lines` refresh is written as `v: 2` (AnalyzeGamePayloadV2), so a worker built before it (whose claim takes
 * `v` ≤ 1 only, queue/claim.ts) never claims one and a build that does claim one releases it untouched ("newer")
 * instead of failing it for good as an unknown reason. Every other kind reads `v: 1` only.
 */
export const PAYLOAD_V_MAX_OF = {
  ANALYZE_GAME: 2,
  LEGEND_COMPARE: 1,
  HOUSEKEEPING: 1,
  IMPORT_SYNC: 1,
  IMPORT_PURGE: 1,
  EXTRACT_MISTAKES: 1,
  RECOMPUTE_WEAKNESS: 1,
  REVIEW_TEXT: 1,
  MILESTONES_EVALUATE: 1,
  NOTIFY_DISPATCH: 1,
  NOTIFY_REMINDERS: 1,
  NOTIFY_WEEKLY: 1,
  MEMBERSHIP_PAUSE_EDGE: 1,
  R2_SWEEP: 1,
  EXPORT_BUILD: 1,
  ACCOUNT_PURGE: 1,
  BACKUP: 1,
  BILLING_CUSTOMER_SYNC: 1,
  RETIRED_CUSTOMER_SYNC: 1,
} as const satisfies Record<RunJobKind, number>;
/**
 * The highest payload version this build reads of any kind (the claim's filter). A claimed row whose `v` is above its
 * own kind's PAYLOAD_V_MAX_OF is released untouched by the runner (readJobPayload → `newer`).
 */
export const PAYLOAD_V_MAX = 2;

/** P4 appends `import` (imported games: the batch writer's eager ranks and the backlog slices, phase-04 §8.8–8.9). */
/**
 * P6 FIX-2 appends `weakness_lines` (docs/decisions.md D-P6-FIX2-8): a finished analysis's member errors searched for
 * their pass-1 lines and refutations and the five weakness input columns rewritten, nothing else (its own dedupe key
 * `weaklines:<gameId>`, no userId: the game's analysis status, review and job row are never touched).
 */
export const ANALYZE_REASONS = ["live_end", "bot_end", "opened", "retry", "regrade", "backfill", "smoke", "import", "weakness_lines"] as const;
export type AnalyzeReason = (typeof ANALYZE_REASONS)[number];

/** The longest game an `evalHint` may describe (games."plyCount" is a smallint; Lichess games stay far below). */
export const EVAL_HINT_MAX_PLIES = 2_000;
/** Mate scores are `sign · (30000 − n)` (CA codec), so every centipawn value fits ±30000. */
export const EVAL_HINT_MAX_ABS = 30_000;

/**
 * P4 (phase-04 §6.4, §8.7; R-LI-08): White-POV centipawns per position from the Lichess export (`analysis[i].eval`,
 * or a mate as `sign · (30000 − |n|)`), sent only when it covers every ply. Lets the worker skip pass 1 and write
 * `evalSource = LICHESS` (or `MIXED` when it had to fill gaps).
 */
export const EvalHint = z.object({
  source: z.literal("lichess"),
  cp: z.array(z.int().min(-EVAL_HINT_MAX_ABS).max(EVAL_HINT_MAX_ABS)).min(1).max(EVAL_HINT_MAX_PLIES),
});
export type EvalHint = z.infer<typeof EvalHint>;

/**
 * Both P4 fields are optional, so `v` stays 1: a P3 worker strips them (zod `object`), a P4 worker reads them.
 * `importRunId`: P3's final batch also bumps `import_runs.analysed` (a no-op once the run row is pruned).
 */
export const AnalyzeGamePayloadV1 = z.object({
  v: z.literal(1),
  gameId: BigIntString,
  gameRef: z.string().min(1).max(40),
  reason: z.enum(ANALYZE_REASONS),
  importRunId: BigIntString.optional(),
  evalHint: EvalHint.optional(),
});
export type AnalyzeGamePayloadV1 = z.infer<typeof AnalyzeGamePayloadV1>;

/**
 * P6 FIX-3 (D-P6-FIX3-2): the `weakness_lines` refresh of one game (dedupe key `weaklines:<gameId>`, no userId). Its
 * own payload version, so a worker built before it never claims it (PAYLOAD_V_MAX_OF). A `v: 1` row with this reason
 * (written by the FIX-2 build) is still read by AnalyzeGamePayloadV1. The optional P4 fields stay in the shape (never
 * written here) so the handler reads one type.
 */
export const AnalyzeGamePayloadV2 = AnalyzeGamePayloadV1.extend({
  v: z.literal(2),
  reason: z.literal("weakness_lines"),
});
export type AnalyzeGamePayloadV2 = z.infer<typeof AnalyzeGamePayloadV2>;

/** The payload of a `weakness_lines` row (@repo/db weaknessLinesSql writes exactly this shape). */
export function weaknessLinesPayload(gameId: Id, gameRef: string): AnalyzeGamePayloadV2 {
  return AnalyzeGamePayloadV2.parse({ v: 2, gameId: String(gameId), gameRef, reason: "weakness_lines" });
}

export const LegendComparePayloadV1 = z.object({
  v: z.literal(1),
  gameId: BigIntString,
  userId: BigIntString,
  gameRef: z.string().min(1).max(40),
});
export type LegendComparePayloadV1 = z.infer<typeof LegendComparePayloadV1>;

export const HousekeepingPayloadV1 = z.object({ v: z.literal(1), day: IsoDay });
export type HousekeepingPayloadV1 = z.infer<typeof HousekeepingPayloadV1>;

/** `ImportTrigger` (DB spelling: job payloads are internal and keep the Postgres enum values, D4-25). */
export const IMPORT_TRIGGERS_DB = ["INITIAL", "MANUAL", "DAILY", "RETRY"] as const;
export type ImportTriggerDb = (typeof IMPORT_TRIGGERS_DB)[number];

/**
 * IMPORT_SYNC (phase-04 §6.4). `runId` = the `import_runs` row this job drives; null for a DAILY wake that creates
 * its run only when it finds new games (a DAILY run with 0 new games is never inserted, §6.8).
 */
export const ImportSyncPayloadV1 = z.object({
  v: z.literal(1),
  linkedAccountId: BigIntString,
  runId: BigIntString.nullable(),
  trigger: z.enum(IMPORT_TRIGGERS_DB),
});
export type ImportSyncPayloadV1 = z.infer<typeof ImportSyncPayloadV1>;

/** IMPORT_PURGE (phase-04 §8.12): purges by (userId, source), so it works after the link row is gone. */
export const ImportPurgePayloadV1 = z.object({
  v: z.literal(1),
  userId: BigIntString,
  provider: z.enum(["CHESSCOM", "LICHESS"]),
  /**
   * Set by an unlink with "delete games" (m4s / D2): the purge removes only the member's rows of this source that an
   * unlink marked (game_players."purgeLinkId"; this link's, and any other link removed the same way before the job
   * ran). Absent: every row of the member and source (the ops rollback tool, and purges queued before m4s).
   */
  linkedAccountId: BigIntString.optional(),
  requestedAt: z.iso.datetime(),
});
export type ImportPurgePayloadV1 = z.infer<typeof ImportPurgePayloadV1>;

/**
 * EXTRACT_MISTAKES (phase-05 plan §7.6, feasibility §9 rule 2): one member side of an already-analysed game. Ids are
 * decimal strings like every payload here, so the backfill's `jsonb_build_object` must cast them (`gp."gameId"::text`).
 * A reader skips an unknown `v` (readJobPayload → `newer`).
 */
export const ExtractMistakesPayloadV1 = z.object({
  v: z.literal(1),
  gameId: BigIntString,
  userId: BigIntString,
});
export type ExtractMistakesPayloadV1 = z.infer<typeof ExtractMistakesPayloadV1>;

/**
 * Why a RECOMPUTE_WEAKNESS row was (re)armed (phase-06 plan §7.4.1 triggers): `analysis` an in-scope ANALYZE_GAME
 * finished with a READY profile; `first_build` the analysed count reached 5, 10, 15, 20+; `import` an IMPORT_SYNC
 * finished; `user` / `scope` TR-12 (Retry, auto-build / Include bullet); `heal` / `algo` / `weekly` the daily slice
 * and B-W3.
 */
/**
 * `removed` (FIX-1): the member's games were purged (IMPORT_PURGE: an unlink or a source purge) or a Mistake Bank card
 * was removed, so the profile's counts or its example positions may name rows that are gone.
 */
export const WEAKNESS_TRIGGERS = ["analysis", "first_build", "import", "user", "scope", "heal", "algo", "weekly", "removed"] as const;
export type WeaknessTrigger = (typeof WEAKNESS_TRIGGERS)[number];

/**
 * RECOMPUTE_WEAKNESS (phase-06 plan §7.4.2). Every enqueue MERGES its payload into the row (`payload || $new`), so
 * `userAt` (the last TR-12 request, the durable 600 s limit) survives later triggers, and the upsert adds `rerun:
 * true` to a RUNNING row (completion re-queues it). `z.object`: keys a newer build adds to the merged document are
 * stripped, never a failure.
 */
export const RecomputeWeaknessPayloadV1 = z.object({
  v: z.literal(1),
  trigger: z.enum(WEAKNESS_TRIGGERS),
  userAt: z.iso.datetime().optional(),
  rerun: z.boolean().optional(),
});
export type RecomputeWeaknessPayloadV1 = z.infer<typeof RecomputeWeaknessPayloadV1>;

/**
 * REVIEW_TEXT (phase-07 plan §7.8): the text of one member side. `promptVersion` = the worker prompt the enqueuer
 * targeted (a job for an older version than the worker's is still written with the worker's, the D16 patch keeps the
 * newest); `llm` = the web's `review-llm-text` flag at enqueue (false → the templates, no model call). Live-game
 * completions set `llm: true` and rely on the worker's `REVIEW_LLM_TEXT` env gate alone.
 */
export const ReviewTextPayloadV1 = z.object({
  v: z.literal(1),
  gameId: BigIntString,
  color: z.enum(["w", "b"]),
  promptVersion: z.int().min(1).max(9_999),
  llm: z.boolean(),
});
export type ReviewTextPayloadV1 = z.infer<typeof ReviewTextPayloadV1>;

// ── P10 (phase-10 plan §7.8): dedupe keys and payloads of the account and notification kinds ───────────────────
/** A UTC minute of the day, 0..1439 (`user_settings."reminderUtcMinute"`). */
export const UtcMinute = z.int().min(0).max(1439);
/** An ISO week, `yyyy-Www` (the weekly digest's dedupe). */
export const IsoWeek = z.string().regex(/^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/);
/** An IANA zone name as stored in `users."timeZone"` (VarChar 64). */
export const TimeZoneName = z.string().min(1).max(64).regex(/^[A-Za-z0-9_+\-/]+$/);
/** An `account_deletions.id` (cuid). */
export const DeletionId = z.string().regex(/^[a-z0-9]{20,32}$/);

function userIdText(userId: Id, fn: string): string {
  const s = String(userId);
  if (!/^[1-9][0-9]{0,18}$/.test(s)) throw new Error(`${fn}: "${s}" is not a user id`);
  return s;
}
function dayText(day: string, fn: string): string {
  if (!IsoDay.safeParse(day).success) throw new Error(`${fn}: "${day}" is not yyyy-mm-dd`);
  return day;
}

/** `ms:<userId>`: the ONE debounced MILESTONES_EVALUATE row per member (re-armed after it finishes). */
export function milestonesDedupeKey(userId: Id): string {
  return `ms:${userIdText(userId, "milestonesDedupeKey")}`;
}

/** `notify-drain:<yyyy-mm-ddThh:mm>`: one NOTIFY_DISPATCH drain per UTC minute of a notification's runAt. */
export function notifyDrainDedupeKey(runAt: Date): string {
  if (Number.isNaN(runAt.getTime())) throw new Error("notifyDrainDedupeKey: invalid date");
  return `notify-drain:${runAt.toISOString().slice(0, 16)}`;
}

/** `rem:<UTC date>:<minute>`: one NOTIFY_REMINDERS run per UTC day and reminder minute. */
export function remindersDedupeKey(day: string, minute: number): string {
  if (!UtcMinute.safeParse(minute).success) throw new Error(`remindersDedupeKey: bad minute ${minute}`);
  return `rem:${dayText(day, "remindersDedupeKey")}:${minute}`;
}

/**
 * `rem:<UTC date>:<minute>:dst<run minute>`: the p10-dst slice's scoped NOTIFY_REMINDERS run of the members stored at
 * `minute` whose local reminder time falls at the UTC minute `runMinute` on that day (the day their zone changes offset).
 */
export function remindersDstDedupeKey(day: string, minute: number, runMinute: number): string {
  if (!UtcMinute.safeParse(runMinute).success) throw new Error(`remindersDstDedupeKey: bad minute ${runMinute}`);
  return `${remindersDedupeKey(day, minute)}:dst${runMinute}`;
}

/** `wk:<tz>:<isoWeek>`: one NOTIFY_WEEKLY run per time zone and ISO week. */
export function weeklyDedupeKey(timeZone: string, isoWeek: string): string {
  if (!TimeZoneName.safeParse(timeZone).success) throw new Error(`weeklyDedupeKey: bad zone "${timeZone}"`);
  if (!IsoWeek.safeParse(isoWeek).success) throw new Error(`weeklyDedupeKey: bad week "${isoWeek}"`);
  return `wk:${timeZone}:${isoWeek}`;
}

export const PAUSE_EDGES = ["start", "end"] as const;
export type PauseEdge = (typeof PAUSE_EDGES)[number];

/** `pause:<userId>:<edge>:<UTC date of the edge>`: one MEMBERSHIP_PAUSE_EDGE row per pause edge. */
export function pauseEdgeDedupeKey(userId: Id, edge: PauseEdge, day: string): string {
  if (!(PAUSE_EDGES as readonly string[]).includes(edge)) throw new Error(`pauseEdgeDedupeKey: bad edge ${String(edge)}`);
  return `pause:${userIdText(userId, "pauseEdgeDedupeKey")}:${edge}:${dayText(day, "pauseEdgeDedupeKey")}`;
}

/** `cron:R2_SWEEP:<UTC date>`: one R2_SWEEP per day, planned with HOUSEKEEPING. */
export function r2SweepDedupeKey(day: string): string {
  return `cron:R2_SWEEP:${dayText(day, "r2SweepDedupeKey")}`;
}

/** `export:<userId>:<UTC date>`: one EXPORT_BUILD per member and day (the 24 h limit itself is the export row). */
export function exportDedupeKey(userId: Id, day: string): string {
  return `export:${userIdText(userId, "exportDedupeKey")}:${dayText(day, "exportDedupeKey")}`;
}

/** `purge:<accountDeletionId>`: the ACCOUNT_PURGE row of one deletion (each step retry re-arms it in the future). */
export function accountPurgeDedupeKey(deletionId: string): string {
  if (!DeletionId.safeParse(deletionId).success) throw new Error(`accountPurgeDedupeKey: bad deletion id "${deletionId}"`);
  return `purge:${deletionId}`;
}

/** `billingcust:<userId>` (plan §7.8): the customer sync of one member at the payment provider. */
export function accountSyncDedupeKey(userId: Id): string {
  return `billingcust:${userIdText(userId, "accountSyncDedupeKey")}`;
}

/** Why a MILESTONES_EVALUATE row was (re)armed (§7.8 triggers). */
export const MILESTONE_TRIGGERS = ["analysis", "import", "session", "tournament", "backfill", "backstop"] as const;
export type MilestoneTrigger = (typeof MILESTONE_TRIGGERS)[number];

/** MILESTONES_EVALUATE: `silent` (B14) awards without toasts or notifications; `rerun` set on a RUNNING row. */
export const MilestonesEvaluatePayloadV1 = z.object({
  v: z.literal(1),
  userId: BigIntString,
  trigger: z.enum(MILESTONE_TRIGGERS),
  silent: z.boolean().optional(),
  rerun: z.boolean().optional(),
});
export type MilestonesEvaluatePayloadV1 = z.infer<typeof MilestonesEvaluatePayloadV1>;

/** NOTIFY_DISPATCH: drains every due notification; the minute is informational (the dedupe key's). */
export const NotifyDispatchPayloadV1 = z.object({ v: z.literal(1), minute: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/) });
export type NotifyDispatchPayloadV1 = z.infer<typeof NotifyDispatchPayloadV1>;

/**
 * NOTIFY_REMINDERS: the members whose reminder falls on this UTC minute of this UTC day. `users` (optional, the p10-dst
 * slice's DST runs, verify-2 C5a) narrows the run to those members of the minute: on the day a zone's offset changes,
 * a member's local reminder time falls on a different UTC minute than the stored one before the next recompute.
 */
export const NotifyRemindersPayloadV1 = z.object({
  v: z.literal(1),
  day: IsoDay,
  minute: UtcMinute,
  users: z.array(BigIntString).min(1).max(1000).optional(),
});
export type NotifyRemindersPayloadV1 = z.infer<typeof NotifyRemindersPayloadV1>;

/** NOTIFY_WEEKLY: the digest of the members in one zone for one ISO week. */
export const NotifyWeeklyPayloadV1 = z.object({ v: z.literal(1), timeZone: TimeZoneName, isoWeek: IsoWeek });
export type NotifyWeeklyPayloadV1 = z.infer<typeof NotifyWeeklyPayloadV1>;

/** MEMBERSHIP_PAUSE_EDGE: `start` at pausedFrom, `end` at pausedUntil + 6 h (D6). */
export const PauseEdgePayloadV1 = z.object({ v: z.literal(1), userId: BigIntString, edge: z.enum(PAUSE_EDGES) });
export type PauseEdgePayloadV1 = z.infer<typeof PauseEdgePayloadV1>;

/** R2_SWEEP: expired exports and orphaned avatars of one day's run. */
export const R2SweepPayloadV1 = z.object({ v: z.literal(1), day: IsoDay });
export type R2SweepPayloadV1 = z.infer<typeof R2SweepPayloadV1>;

/** EXPORT_BUILD: the `data_export_jobs` row (referenceId) of one member. */
export const ExportBuildPayloadV1 = z.object({
  v: z.literal(1),
  userId: BigIntString,
  exportRef: z.string().min(1).max(40),
});
export type ExportBuildPayloadV1 = z.infer<typeof ExportBuildPayloadV1>;

/** ACCOUNT_PURGE: the outbox row of one deletion (the user row is gone; no PII here). */
export const AccountPurgePayloadV1 = z.object({ v: z.literal(1), deletionId: DeletionId });
export type AccountPurgePayloadV1 = z.infer<typeof AccountPurgePayloadV1>;

/** BILLING_CUSTOMER_SYNC (priority ACCOUNT_SYNC): push the member's name and email to the payment provider's customer. */
export const AccountSyncPayloadV1 = z.object({ v: z.literal(1), userId: BigIntString });
export type AccountSyncPayloadV1 = z.infer<typeof AccountSyncPayloadV1>;

/**
 * P13 BACKUP: the UTC day the copy is for (its daily key), and `manual` for a run seed-recurring.ts --backup-now asked
 * for (it runs even with BACKUP_ENABLED off, checks in with no Sentry monitor and plans no next row).
 */
export const BackupPayloadV1 = z.object({ v: z.literal(1), day: IsoDay, manual: z.literal(true).optional() });
export type BackupPayloadV1 = z.infer<typeof BackupPayloadV1>;

/** The payload schema of each kind a worker of this build runs (P3/P5 engine lane, P4/P6/P7/P10 I/O lane). */
export const JOB_PAYLOADS = {
  ANALYZE_GAME: z.union([AnalyzeGamePayloadV1, AnalyzeGamePayloadV2]),
  LEGEND_COMPARE: LegendComparePayloadV1,
  HOUSEKEEPING: HousekeepingPayloadV1,
  IMPORT_SYNC: ImportSyncPayloadV1,
  IMPORT_PURGE: ImportPurgePayloadV1,
  EXTRACT_MISTAKES: ExtractMistakesPayloadV1,
  RECOMPUTE_WEAKNESS: RecomputeWeaknessPayloadV1,
  REVIEW_TEXT: ReviewTextPayloadV1,
  MILESTONES_EVALUATE: MilestonesEvaluatePayloadV1,
  NOTIFY_DISPATCH: NotifyDispatchPayloadV1,
  NOTIFY_REMINDERS: NotifyRemindersPayloadV1,
  NOTIFY_WEEKLY: NotifyWeeklyPayloadV1,
  MEMBERSHIP_PAUSE_EDGE: PauseEdgePayloadV1,
  R2_SWEEP: R2SweepPayloadV1,
  EXPORT_BUILD: ExportBuildPayloadV1,
  ACCOUNT_PURGE: AccountPurgePayloadV1,
  BACKUP: BackupPayloadV1,
  BILLING_CUSTOMER_SYNC: AccountSyncPayloadV1,
  RETIRED_CUSTOMER_SYNC: AccountSyncPayloadV1,
} as const satisfies Record<RunJobKind, z.ZodType>;
export type JobPayload<K extends RunJobKind> = z.infer<(typeof JOB_PAYLOADS)[K]>;

export type PayloadRead<K extends RunJobKind> =
  | { ok: true; payload: JobPayload<K> }
  /** `newer`: a later build wrote it; the claimer releases the job untouched. `invalid`: fail the job. */
  | { ok: false; reason: "newer" | "invalid" };

/** Reads a claimed job's payload: a version above its kind's PAYLOAD_V_MAX_OF is `newer` (release it), anything else is parsed. */
export function readJobPayload<K extends RunJobKind>(kind: K, payload: unknown): PayloadRead<K> {
  const v = typeof payload === "object" && payload !== null ? (payload as { v?: unknown }).v : undefined;
  if (typeof v === "number" && Number.isInteger(v) && v > PAYLOAD_V_MAX_OF[kind]) return { ok: false, reason: "newer" };
  const parsed = JOB_PAYLOADS[kind].safeParse(payload);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  return { ok: true, payload: parsed.data as JobPayload<K> };
}

// ── The review ETA (phase-03 plan §5.2 `queue`, §5.8 the game-over seed) ──────────────────────────────────────────
// One model for every place that shows "about N s": the finish statement's seed (@repo/db finishAnalysisOf, socket
// and bot complete) and the web's A2/A3/A4 answers. Dev SLO class (§9.1, worker on 0.75 core): pass 1 at ~0.35 s a
// ply plus ≤ 6 pass-2 positions; a 60-ply game is ready in ~25 s. Display estimates only, never deadlines.
export const ETA_SECONDS_PER_PLY = 0.35;
export const ETA_PASS2_SECONDS = 5;
/** What one job ahead in the queue costs on average. */
export const ETA_SECONDS_PER_QUEUED_JOB = 25;

/** Seconds until an analysis with `remainingPlies` still to grade is likely ready, with `ahead` jobs before it (≥ 1). */
export function analysisEtaSec(input: { ahead: number; remainingPlies: number }): number {
  const own = Math.max(0, input.remainingPlies) * ETA_SECONDS_PER_PLY + ETA_PASS2_SECONDS;
  return Math.max(1, Math.ceil(Math.max(0, input.ahead) * ETA_SECONDS_PER_QUEUED_JOB + own));
}
