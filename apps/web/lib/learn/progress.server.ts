// LRN-2 `POST /api/learn/lessons/{slug}/progress` (phase-08 plan §7.3, §8.7, D8-4): the lesson outbox flush.
//
// Pure core `applyLessonEvents()` (unit-tested in progress.test.ts) + one interactive transaction:
//
//   1  INSERT … ON CONFLICT DO UPDATE … RETURNING   the member's progress row, created when absent, locked
//   2  UPDATE lesson_progress                        only when the batch changed it
//   3  pg_advisory_xact_lock(LOCK_TRAIN_ATTEMPTS)    only when the day is touched: P5's W1 lock, so a lesson write and
//                                                    an attempts batch never race on the streak
//   4  the day read                                  profile (locked when touching) + the training_days rows around
//                                                    today + the member's other completed lessons (the milestone)
//   5  the day write                                 training_days upsert (lessonsDone, planDone) + the streak
//
// ≤ 5 statements (§9.1 budget 6; +2 once, for a member's very first training write, when the training profile row is
// created with P5's seed). Idempotency is natural (D8-4): `eventId = runId:seq`, and a row keeps `runId` + `lastSeq`.
// Every timestamp is the request clock `ctx.now`; the training day is P5's (`trainClock`, day start 04:00 local,
// pinned across a zone change, IC §0.22), and the day + streak write mirrors P5's `w1WriteSql` `td`/`tp` statements.
import "server-only";
import { Prisma } from "@repo/db";
import { buildLessonCheckpoints, parseDailyPlan, parseLessonCheckpoints, type CheckpointResult } from "@repo/db/json";
import type { LessonEvent, LessonProgressBody, LessonProgressOut } from "@repo/contracts/http/learn";
import { LESSON_FROM } from "@repo/analytics";
import { clampCounts, countResults, starsFor } from "@repo/chess-training/lesson/stars";
import { addDaysToKey, dayAnchorOf, dayKey } from "@repo/chess-training/day";
import { applyStreak, type StreakState } from "@repo/chess-training/streak";
import { DEFAULT_DAY_START_HOUR, DEFAULT_RELEASE_HOUR } from "@repo/chess-training/constants";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import type { Viewer } from "@/lib/auth/viewer";
import { lessonsIndex, type LessonIndexRow } from "@/lib/data/catalog/volumes";
import { timeZoneOf, trainClock } from "@/lib/train/day.server";
import { dayParam, LOCK_TRAIN_ATTEMPTS, memberLockSql, NOW_UTC, num, trainDeps, type TrainDb, type TrainDeps } from "@/lib/train/db.server";
import { defaultProfile, insertProfileSql, ratingsSql, seedOf, type RatingSource } from "@/lib/train/profile.server";

export type LessonFrom = (typeof LESSON_FROM)[number];
export type LessonStatusDb = "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED";

/** What the transaction needs of the lesson (from the cached `lessonsIndex()`, no query). */
export type LessonFacts = Pick<LessonIndexRow, "id" | "slug" | "startPly" | "endPly" | "checkpointPlies" | "contentVersion">;

/** One `lesson_progress` row as the core sees it. */
export type ProgressState = {
  status: LessonStatusDb;
  lastPly: number | null;
  contentVersion: number;
  bestStars: number;
  lastStars: number;
  attempts: number;
  /** The current run's answers by checkpoint ply (`LessonCheckpointsV1`). */
  checkpoints: Record<string, CheckpointResult>;
  runId: string | null;
  lastSeq: number;
  runCompletedAt: Date | null;
  completedAt: Date | null;
};

export type ApplyResult =
  | { kind: "conflict"; contentVersion: number }
  | {
      kind: "ok";
      row: ProgressState;
      /** The row differs from the stored one (an UPDATE is needed). */
      changed: boolean;
      /** A checkpoint resolved or the run completed: the training day is touched (P5 final: a checkpoint counts). */
      touchDay: boolean;
      /** This batch completed the run (once per run). */
      completed: boolean;
      /** The run completed and the row had never been completed before (`bestStars` was 0). */
      firstEver: boolean;
      /** A `start` that opened a new run (telemetry `learn_lesson_started`). */
      started: { resume: boolean; attemptNo: number } | null;
      /** Checkpoints applied by this batch, in order (telemetry `learn_lesson_checkpoint`). */
      checkpoints: { ply: number; result: CheckpointResult }[];
      /** The counts the completion was scored with, and the client's duration. */
      completion: { stars: number; hints: number; shown: number; firstTry: number; durationMs: number } | null;
    };

/** A fresh row (what the INSERT writes before any event applies). */
export function emptyProgress(): ProgressState {
  return {
    status: "NOT_STARTED",
    lastPly: null,
    contentVersion: 1,
    bestStars: 0,
    lastStars: 0,
    attempts: 0,
    checkpoints: {},
    runId: null,
    lastSeq: 0,
    runCompletedAt: null,
    completedAt: null,
  };
}

/**
 * The batch's per-event problems against the lesson (plan §7.3 `validation_failed`): a checkpoint `ply` that is not a
 * checkpoint of this lesson, or a `position.ply` outside `[startPly, endPly]`. Checked before anything applies, so a
 * bad batch writes nothing.
 */
export function lessonEventIssues(events: readonly LessonEvent[], lesson: Pick<LessonFacts, "startPly" | "endPly" | "checkpointPlies">): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  const cps = new Set(lesson.checkpointPlies);
  events.forEach((e, i) => {
    if (e.type === "checkpoint" && !cps.has(e.ply)) out.push({ path: `events.${i}.ply`, message: `ply ${e.ply} is not a checkpoint of this lesson` });
    if (e.type === "position" && (e.ply < lesson.startPly || e.ply > lesson.endPly)) {
      out.push({ path: `events.${i}.ply`, message: `ply ${e.ply} is outside ${lesson.startPly}–${lesson.endPly}` });
    }
  });
  return out;
}

const sameRow = (a: ProgressState, b: ProgressState) =>
  a.status === b.status &&
  a.lastPly === b.lastPly &&
  a.contentVersion === b.contentVersion &&
  a.bestStars === b.bestStars &&
  a.lastStars === b.lastStars &&
  a.attempts === b.attempts &&
  JSON.stringify(a.checkpoints) === JSON.stringify(b.checkpoints) &&
  a.runId === b.runId &&
  a.lastSeq === b.lastSeq &&
  (a.runCompletedAt?.getTime() ?? null) === (b.runCompletedAt?.getTime() ?? null) &&
  (a.completedAt?.getTime() ?? null) === (b.completedAt?.getTime() ?? null);

/**
 * Applies one LRN-2 batch to a progress row (plan §8.7, verbatim where it is explicit):
 *
 * - events apply in `seq` order; an event of the row's run with `seq ≤ lastSeq` is a replay and is skipped;
 * - `start` checks `contentVersion` (a mismatch is a conflict, nothing applies); a new `runId` opens a run: the
 *   answers and `runCompletedAt` reset, **`lastSeq` restarts at 0** (each run is its own sequence, WP-T issue 1), and
 *   `attempts + 1` unless it is a resume. A resume keeps the previous run's answers up to the row's `lastPly` (the
 *   player shows them as earned), so a resumed run's stars and sentence cover the whole lesson;
 * - events of another run than the row's (a stale run's late beacon) are skipped;
 * - `checkpoint` records the first result of that ply in the run; `position` moves the resume point;
 * - `complete` applies once per run: the counts come from the row's answers when it holds every checkpoint, else from
 *   the client, clamped to the lesson's checkpoint count; `stars = max(1, 3 − hints − shown)`.
 */
export function applyLessonEvents(
  stored: ProgressState,
  runId: string,
  events: readonly LessonEvent[],
  lesson: Pick<LessonFacts, "checkpointPlies" | "contentVersion">,
  now: Date,
): ApplyResult {
  const row: ProgressState = { ...stored, checkpoints: { ...stored.checkpoints } };
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  let touchDay = false;
  let completed = false;
  let firstEver = false;
  let started: { resume: boolean; attemptNo: number } | null = null;
  const checkpoints: { ply: number; result: CheckpointResult }[] = [];
  let completion: { stars: number; hints: number; shown: number; firstTry: number; durationMs: number } | null = null;

  for (const e of sorted) {
    if (row.runId === runId && e.seq <= row.lastSeq) continue;
    if (e.type === "start") {
      if (e.contentVersion !== lesson.contentVersion) return { kind: "conflict", contentVersion: lesson.contentVersion };
      if (row.runId !== runId) {
        const keep: Record<string, CheckpointResult> = {};
        if (e.resume && row.contentVersion === lesson.contentVersion && row.lastPly !== null) {
          for (const [ply, result] of Object.entries(row.checkpoints)) if (Number(ply) <= row.lastPly) keep[ply] = result;
        }
        row.runId = runId;
        row.checkpoints = keep;
        row.runCompletedAt = null;
        row.lastSeq = 0;
        if (!e.resume) row.attempts += 1;
        started = { resume: e.resume, attemptNo: Math.max(1, row.attempts) };
      }
      row.status = row.status === "COMPLETED" ? "COMPLETED" : "IN_PROGRESS";
      row.contentVersion = lesson.contentVersion;
    } else if (row.runId !== runId) {
      continue;
    } else if (e.type === "checkpoint") {
      const key = String(e.ply);
      if (row.checkpoints[key] === undefined) {
        row.checkpoints[key] = e.result;
        checkpoints.push({ ply: e.ply, result: e.result });
      }
      touchDay = true;
    } else if (e.type === "position") {
      row.lastPly = e.ply;
    } else if (e.type === "complete" && row.runCompletedAt === null) {
      const n = lesson.checkpointPlies.length;
      const all = lesson.checkpointPlies.every((p) => row.checkpoints[String(p)] !== undefined);
      const counts = all
        ? countResults(Object.fromEntries(lesson.checkpointPlies.map((p) => [p, row.checkpoints[String(p)]!])))
        : clampCounts({ hints: e.hints, shown: e.shown, firstTry: e.firstTry }, n);
      const stars = starsFor(counts);
      firstEver = row.bestStars === 0;
      row.lastStars = stars;
      row.bestStars = Math.max(row.bestStars, stars);
      row.status = "COMPLETED";
      row.completedAt = row.completedAt ?? now;
      row.runCompletedAt = now;
      row.lastPly = null;
      completed = true;
      touchDay = true;
      completion = { stars, hints: counts.hints, shown: counts.shown, firstTry: counts.firstTry, durationMs: e.durationMs };
    }
    if (row.runId === runId) row.lastSeq = Math.max(row.lastSeq, e.seq);
  }
  return {
    kind: "ok",
    row,
    changed: !sameRow(row, stored),
    touchDay,
    completed,
    firstEver,
    started,
    checkpoints,
    completion,
  };
}

/** The plan bit of today's lesson step for `slug` (`1 << i`), or 0 (plan §8.7: computed in TS). */
export function lessonStepBit(plan: unknown, slug: string): number {
  const parsed = parseDailyPlan(plan);
  if (!parsed) return 0;
  const i = parsed.steps.findIndex((s) => s.kind === "lesson" && lessonSlugOfHref(s.href) === slug);
  return i < 0 ? 0 : 1 << i;
}

/** `/learn/lessons/<slug>?from=plan` → `<slug>`, else null. */
export function lessonSlugOfHref(href: string): string | null {
  const m = /^\/learn\/lessons\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:[/?#]|$)/.exec(href);
  return m ? m[1]! : null;
}

/** `?from=` of the player page that sent the batch (its Referer; same origin only), when it is a known entry. */
export function lessonFromOf(referer: string | null, origin: string): LessonFrom | null {
  if (!referer) return null;
  try {
    const url = new URL(referer);
    if (url.origin !== origin || !lessonSlugOfHref(url.pathname)) return null;
    const from = url.searchParams.get("from");
    return (LESSON_FROM as readonly string[]).includes(from ?? "") ? (from as LessonFrom) : null;
  } catch {
    return null;
  }
}

// ── The transaction ──────────────────────────────────────────────────────────────────────────────────────────────

type ProgressDbRow = {
  status: string;
  lastPly: number | null;
  contentVersion: number;
  bestStars: number;
  lastStars: number;
  attempts: number;
  checkpoints: unknown;
  runId: string | null;
  lastSeq: number;
  runCompletedAt: Date | null;
  completedAt: Date | null;
};

const PROGRESS_COLS = Prisma.sql`status::text AS status, "lastPly", "contentVersion", "bestStars", "lastStars", attempts, checkpoints,
  "runId"::text AS "runId", "lastSeq", "runCompletedAt", "completedAt"`;

export function progressOfRow(r: ProgressDbRow): ProgressState {
  const status = r.status === "COMPLETED" || r.status === "IN_PROGRESS" ? r.status : "NOT_STARTED";
  return {
    status,
    lastPly: r.lastPly === null ? null : num(r.lastPly),
    contentVersion: num(r.contentVersion),
    bestStars: num(r.bestStars),
    lastStars: num(r.lastStars),
    attempts: num(r.attempts),
    checkpoints: parseLessonCheckpoints(r.checkpoints) ?? {},
    runId: r.runId,
    lastSeq: num(r.lastSeq),
    runCompletedAt: r.runCompletedAt,
    completedAt: r.completedAt,
  };
}

/** Statement 1: the row, created when absent, locked for this transaction. */
export function lockProgressSql(userId: bigint, lessonId: bigint, now: Date): Prisma.Sql {
  return Prisma.sql`INSERT INTO lesson_progress ("userId", "lessonId", "startedAt", "updatedAt")
    VALUES (${userId}, ${lessonId}, (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'), ${NOW_UTC})
    ON CONFLICT ("userId", "lessonId") DO UPDATE SET "userId" = EXCLUDED."userId"
    RETURNING ${PROGRESS_COLS}`;
}

const ts = (d: Date | null) => (d ? Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')` : Prisma.sql`NULL`);

/** Statement 2. */
export function updateProgressSql(userId: bigint, lessonId: bigint, r: ProgressState): Prisma.Sql {
  const cps = Object.keys(r.checkpoints).length ? JSON.stringify(buildLessonCheckpoints(r.checkpoints)) : null;
  return Prisma.sql`UPDATE lesson_progress SET status = ${r.status}::"LessonStatus", "lastPly" = ${r.lastPly}::smallint,
      "contentVersion" = ${r.contentVersion}::smallint, "bestStars" = ${r.bestStars}::smallint, "lastStars" = ${r.lastStars}::smallint,
      attempts = ${r.attempts}::smallint, checkpoints = ${cps}::jsonb, "runId" = ${r.runId}::uuid, "lastSeq" = ${r.lastSeq}::smallint,
      "runCompletedAt" = ${ts(r.runCompletedAt)}, "completedAt" = ${ts(r.completedAt)}, "updatedAt" = ${NOW_UTC}
    WHERE "userId" = ${userId} AND "lessonId" = ${lessonId}`;
}

type DayReadRow = {
  profile: { dayStartHour: number; releaseHour: number; dayStreak: number; dayStreakBest: number; lastActiveDay: string | null } | null;
  days: { day: string; plan: unknown; planDone: number; timeZone: string | null; dayStartHour: number | null }[];
  otherCompleted: number;
};

/** Statement 4: the profile (locked when the day is written), the day rows around today, the other completed lessons. */
export function dayReadSql(userId: bigint, lessonId: bigint, around: string, lock: boolean): Prisma.Sql {
  return Prisma.sql`WITH p AS (
      SELECT "dayStartHour", "releaseHour", "dayStreak", "dayStreakBest", to_char("lastActiveDay", 'YYYY-MM-DD') AS "lastActiveDay"
        FROM training_profiles WHERE "userId" = ${userId} ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
    )
    SELECT (SELECT row_to_json(p) FROM p) AS profile,
      (SELECT COALESCE(json_agg(d ORDER BY d.day), '[]'::json) FROM (
        SELECT to_char(day, 'YYYY-MM-DD') AS day, plan, "planDone", "timeZone", "dayStartHour" FROM training_days
         WHERE "userId" = ${userId} AND day >= ${dayParam(addDaysToKey(around, -2))} AND day <= ${dayParam(addDaysToKey(around, 2))}) d) AS days,
      (SELECT count(*)::int FROM lesson_progress WHERE "userId" = ${userId} AND status = 'COMPLETED' AND "lessonId" <> ${lessonId}) AS "otherCompleted"`;
}

/** Statement 5: the training day (lessonsDone, plan bit) and the day streak, one statement (P5's `td`/`tp`). */
export function dayWriteSql(
  userId: bigint,
  w: { day: string; lessons: number; bits: number; timeZone: string; dayStartHour: number; streak: StreakState },
): Prisma.Sql {
  return Prisma.sql`WITH td AS (
      INSERT INTO training_days ("userId", day, "lessonsDone", "planDone", "timeZone", "dayStartHour", "updatedAt")
      VALUES (${userId}, ${dayParam(w.day)}, ${w.lessons}::smallint, ${w.bits}::smallint, ${w.timeZone}, ${w.dayStartHour}::smallint, ${NOW_UTC})
      ON CONFLICT ("userId", day) DO UPDATE SET "lessonsDone" = training_days."lessonsDone" + EXCLUDED."lessonsDone",
        "planDone" = training_days."planDone" | EXCLUDED."planDone", "updatedAt" = ${NOW_UTC}
      RETURNING "planDone"
    ), tp AS (
      UPDATE training_profiles SET "dayStreak" = ${w.streak.dayStreak}::smallint,
          "dayStreakBest" = GREATEST("dayStreakBest", ${w.streak.dayStreakBest}::smallint),
          "lastActiveDay" = ${w.streak.lastActiveDay ? dayParam(w.streak.lastActiveDay) : Prisma.sql`NULL::date`}, "updatedAt" = ${NOW_UTC}
       WHERE "userId" = ${userId}
      RETURNING 1
    )
    SELECT (SELECT "planDone" FROM td) AS "planDone", (SELECT count(*) FROM tp)::int AS profiles`;
}

const parseJson = <T>(v: unknown): T => (typeof v === "string" ? (JSON.parse(v) as T) : (v as T));

export type ProgressOutcome = {
  row: ProgressState;
  planDone: number;
  milestone: boolean;
  result: Extract<ApplyResult, { kind: "ok" }>;
};

/**
 * The transaction for one LRN-2 batch (the lesson is already resolved from `lessonsIndex()` and the events validated).
 * Throws `conflict {reason: content_version_mismatch, details: {contentVersion}}` with nothing written.
 */
export async function applyLessonProgress(
  viewer: Pick<Viewer, "id" | "onboarding" | "user">,
  lesson: LessonFacts,
  body: LessonProgressBody,
  now: Date,
  deps: TrainDeps = trainDeps(),
): Promise<ProgressOutcome> {
  const userId = viewer.id;
  const lessonId = BigInt(lesson.id);
  const tz = timeZoneOf(viewer);
  const telemetry = getRouteDeps().telemetry;
  // plan §10.2: the `learn.progress.apply` span carries the batch size; the statements it ran go to a distribution.
  return telemetry.startSpan("learn.progress.apply", { events: String(body.events.length), lesson: lesson.slug }, () => {
    let statements = 0;
    return deps
      .tx(async (raw) => {
        const db = countingDb(raw, () => statements++);
        const stored = progressOfRow((await db.$queryRaw<ProgressDbRow[]>(lockProgressSql(userId, lessonId, now)))[0]!);
        const result = applyLessonEvents(stored, body.runId, body.events, lesson, now);
        if (result.kind === "conflict") {
          const start = body.events.find((e) => e.type === "start");
          telemetry.captureMessage("lesson.content_mismatch", {
            level: "warning",
            tags: { slug: lesson.slug },
            extra: { client: start?.type === "start" ? start.contentVersion : null, server: result.contentVersion },
          });
          throw new ApiError("conflict", { details: { reason: "content_version_mismatch", contentVersion: result.contentVersion } });
        }
        if (result.changed) await db.$executeRaw(updateProgressSql(userId, lessonId, result.row));
        const day = await touchDay(db, viewer, userId, lessonId, tz, now, result, lesson.slug);
        return { row: result.row, planDone: day.planDone, milestone: isMilestoneRun(result.row, body.runId, day.otherCompleted), result };
      })
      .finally(() => telemetry.distribution("learn.progress.statements", statements, { lesson: lesson.slug }));
  });
}

/** The transaction client with every raw statement counted (the span's statement count). */
function countingDb(db: TrainDb, onStatement: () => void): TrainDb {
  return new Proxy(db, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if ((key === "$queryRaw" || key === "$executeRaw") && typeof value === "function") {
        return (...args: unknown[]) => {
          onStatement();
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return value;
    },
  });
}

/**
 * "Milestone · first legend lesson finished" (S8, derived; persisted milestones are P10's): this run is the lesson's
 * first completion (`completedAt` was set by it) and the member has no other completed lesson. Derived from the row, so
 * a replayed batch answers the same as the first send.
 */
export function isMilestoneRun(row: ProgressState, runId: string, otherCompleted: number): boolean {
  return (
    row.runId === runId &&
    row.runCompletedAt !== null &&
    row.completedAt !== null &&
    row.completedAt.getTime() === row.runCompletedAt.getTime() &&
    otherCompleted === 0
  );
}

/** Statements 3–5: today's plan bits, and (on a checkpoint or a completion) the day row and the streak. */
async function touchDay(
  db: TrainDb,
  viewer: Pick<Viewer, "onboarding">,
  userId: bigint,
  lessonId: bigint,
  tz: string,
  now: Date,
  result: Extract<ApplyResult, { kind: "ok" }>,
  slug: string,
): Promise<{ planDone: number; otherCompleted: number }> {
  const write = result.touchDay;
  if (write) await db.$queryRaw(memberLockSql(LOCK_TRAIN_ATTEMPTS, userId));
  const read = async () => (await db.$queryRaw<Record<string, unknown>[]>(dayReadSql(userId, lessonId, dayKey(now, tz, DEFAULT_DAY_START_HOUR), write)))[0]!;
  let raw = await read();
  let profile = parseJson<DayReadRow["profile"]>(raw.profile);
  if (write && !profile) {
    // A member's first training write: P5's profile row with its rating seed, then read it again (locked).
    const accounts = await db.$queryRaw<RatingSource[]>(ratingsSql(userId));
    await db.$executeRaw(insertProfileSql(userId, defaultProfile(seedOf(viewer, accounts))));
    raw = await read();
    profile = parseJson<DayReadRow["profile"]>(raw.profile);
  }
  const days = parseJson<DayReadRow["days"]>(raw.days);
  const anchor = dayAnchorOf(days);
  const dsh = profile ? num(profile.dayStartHour) : DEFAULT_DAY_START_HOUR;
  const clock = trainClock(now, tz, { dayStartHour: dsh, releaseHour: profile ? num(profile.releaseHour) : DEFAULT_RELEASE_HOUR }, anchor);
  const today = days.find((d) => d.day === clock.today);
  const otherCompleted = num(raw.otherCompleted);
  if (!write) return { planDone: num(today?.planDone), otherCompleted };

  const bits = result.completed ? lessonStepBit(today?.plan, slug) : 0;
  const zone = anchor && clock.today < anchor.day ? anchor : { timeZone: tz, dayStartHour: dsh };
  const before: StreakState = {
    dayStreak: num(profile?.dayStreak),
    dayStreakBest: num(profile?.dayStreakBest),
    lastActiveDay: profile?.lastActiveDay ?? null,
  };
  const written = await db.$queryRaw<{ planDone: number }[]>(
    dayWriteSql(userId, {
      day: clock.today,
      lessons: result.completed ? 1 : 0,
      bits,
      timeZone: zone.timeZone,
      dayStartHour: zone.dayStartHour,
      streak: applyStreak(before, clock.today),
    }),
  );
  return { planDone: num(written[0]?.planDone), otherCompleted };
}

/** The response's `status` wire value. */
export function statusWire(s: LessonStatusDb): LessonProgressOut["status"] {
  return s === "COMPLETED" ? "completed" : s === "IN_PROGRESS" ? "in_progress" : "not_started";
}

/** The run's stars once it completed (null before). */
export function runStars(row: ProgressState, runId: string): number | null {
  return row.runId === runId && row.runCompletedAt ? row.lastStars : null;
}

/** The lesson of `slug` from the cached index (published only), or null. */
export async function lessonFacts(slug: string): Promise<LessonIndexRow | null> {
  return (await lessonsIndex()).get(slug) ?? null;
}
