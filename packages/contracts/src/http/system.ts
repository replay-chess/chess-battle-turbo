import { z } from "zod";
import { IsoDateTime } from "./common";

export const AppEnv = z.enum(["dev", "production", "test", "local"]);
export type AppEnv = z.infer<typeof AppEnv>;

/** GET /api/health?deep=1 */
export const HealthQuery = z.object({ deep: z.literal("1").optional() });
export type HealthQuery = z.infer<typeof HealthQuery>;

/** GET /api/health. `db` and `schema` only with deep=1 (the only path that wakes Neon). */
export const HealthData = z.object({
  ok: z.literal(true),
  buildId: z.string(),
  env: AppEnv,
  time: IsoDateTime,
  db: z.object({ ok: z.boolean(), ms: z.number() }).optional(),
  /**
   * P13 (phase-13 plan §7.1 R1): the applied schema head, read in the same round trip as `db` through the SECURITY
   * DEFINER function `schema_head()` (migration 20261216100100_m13b_schema_head_fn). `head` = the newest finished, not
   * rolled back migration folder, `applied` = how many are applied. Omitted (never a 503) when the function is missing
   * or `replay_app` may not execute it, so the release smoke can assert `head` = the newest folder of the release.
   */
  schema: z.object({ head: z.string().max(200), applied: z.number().int() }).optional(),
  /**
   * P8 (phase-08 plan §8.6 J7 `--publish`): what this build can serve. `learnPlayer` = the build has the P8b lesson
   * player (`/learn/lessons/*`), so a lesson may be published; it says nothing about the `learn-v3` flag.
   */
  features: z.object({ learnPlayer: z.boolean() }).optional(),
  /**
   * Round 7 E, deep=1 only: the coach's engine (the worker's `/engine/analyse`), in names and numbers only, never a URL
   * or key; `reason` when not configured. (Round 8: the last call is no longer reported: on Vercel the health route runs
   * in another function instance than the coach route, so it never saw the coach's calls; the warn log line
   * `coach.engine_call_failed` carries the failures.)
   */
  engine: z
    .object({
      configured: z.boolean(),
      reason: z.enum(["no_url", "bad_url", "no_secret", "secret_malformed", "no_webwk_key"]).optional(),
      timeoutMs: z.number().int(),
    })
    .optional(),
});
export type HealthData = z.infer<typeof HealthData>;

/** GET /api/healthcheck: plain "ok", unchanged for existing monitors (deleted in P11). */
export const HealthcheckText = z.literal("ok");

export const CronTaskResult = z.object({
  ok: z.boolean(),
  ms: z.number(),
  count: z.number().int().optional(),
  /** Per-task tallies, e.g. `{ buckets, windows }` from the rate-limit sweep or the reconcile counts. */
  detail: z.record(z.string(), z.number()).optional(),
  /** A task's structured result (P13 `opsFreshness`: its `OpsFreshness` document, parsed by that task's own schema). */
  data: z.record(z.string(), z.unknown()).optional(),
});
export type CronTaskResult = z.infer<typeof CronTaskResult>;

/** GET /api/cron/daily: one entry per task in lib/cron/tasks/index.ts order. */
export const CronDailyData = z.object({
  tasks: z.record(z.string(), CronTaskResult),
  durationMs: z.number(),
});
export type CronDailyData = z.infer<typeof CronDailyData>;

// ── Phase 11 (phase-11 plan §7.2, §7.3 A6; D10): the maintenance notice ─────────────────────────────────────────────
// Driven by Edge Config store `replay-ops`, key `notice`, read through getOps() (apps/web/lib/system/ops.ts) with an
// adaptive memo; `MAINTENANCE_MODE` / `MAINTENANCE_ENDS_AT` are the env fallback. `GET /api/system/notice` serves it to
// open tabs and to the socket server at boot; the socket's `system:notice` event and P2's broadcast `notice` arm carry
// the same document.

/** The parts of the product a notice takes down. */
export const NOTICE_AREAS = ["all", "online", "coach", "import"] as const;
export const NoticeArea = z.enum(NOTICE_AREAS);
export type NoticeArea = z.infer<typeof NoticeArea>;

export const NoticeMode = z.enum(["scheduled", "active", "resolved"]);

/** Notice times are written by hand (scripts/system/notice.ts, Edge Config): a UTC offset is accepted. */
const NoticeTime = z.iso.datetime({ offset: true });
export type NoticeMode = z.infer<typeof NoticeMode>;

export const SystemNoticeV1 = z
  .object({
    v: z.literal(1),
    /** "2026-11-20-db-move" */
    id: z.string().min(1).max(40),
    mode: NoticeMode,
    startsAt: NoticeTime,
    endsAt: NoticeTime,
    /** "We're moving games to faster servers." */
    message: z.string().max(200),
    affects: z.array(NoticeArea).min(1).max(NOTICE_AREAS.length),
    statusUrl: z.url().max(200).optional(),
  })
  .refine((n) => Date.parse(n.endsAt) >= Date.parse(n.startsAt), { message: "endsAt is before startsAt", path: ["endsAt"] });
export type SystemNoticeV1 = z.infer<typeof SystemNoticeV1>;

// Native apps (docs/native R10): the versions this server serves, per platform. The app sends
// `x-rc-client: ios|android/<semver> (<build>)`; below `min` every call answers 426 `client_upgrade_required`; `latest`
// lets the app offer an update before that. Values: Edge Config `replay-ops` key `clients`, else the NATIVE_* env names
// (apps/web/lib/system/client-versions.ts). `null` = not set (nothing is checked or offered).

/** `<major>.<minor>.<patch>`, numbers only. */
export const ClientVersion = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/);
export type ClientVersion = z.infer<typeof ClientVersion>;

export const ClientVersionInfo = z.object({
  min: ClientVersion.nullable(),
  latest: ClientVersion.nullable(),
  /** The store page, or null while the app has none. */
  storeUrl: z.url().max(300).nullable(),
});
export type ClientVersionInfo = z.infer<typeof ClientVersionInfo>;

export const ClientVersions = z.object({ ios: ClientVersionInfo, android: ClientVersionInfo });
export type ClientVersions = z.infer<typeof ClientVersions>;

/** `details` of a 426 `client_upgrade_required`. */
export const ClientUpgradeDetails = z.object({ minVersion: ClientVersion, storeUrl: z.url().max(300).nullable() });
export type ClientUpgradeDetails = z.infer<typeof ClientUpgradeDetails>;

/**
 * GET /api/system/notice. `notice` is `null` when there is none, it is invalid, or it was resolved more than 10 minutes
 * ago. `clients` is always sent by this server; it is optional so an older cached answer still parses.
 */
export const NoticeResponse = z.object({ notice: SystemNoticeV1.nullable(), clients: ClientVersions.optional() });
export type NoticeResponse = z.infer<typeof NoticeResponse>;

/** A `resolved` notice is still shown (as "We're back") for this long after its end, then reads as none. */
export const NOTICE_RESOLVED_GRACE_MS = 10 * 60 * 1000;

/** `details` of a `503 maintenance` answer the notice drives (P1 reserved `retryAt`). */
export const MaintenanceNoticeDetails = z.object({ retryAt: IsoDateTime, notice: SystemNoticeV1 });
export type MaintenanceNoticeDetails = z.infer<typeof MaintenanceNoticeDetails>;
