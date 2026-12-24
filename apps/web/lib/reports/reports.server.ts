// W7 `POST /api/reports` (phase-05 plan §7.3 W7, api SYS-6; §11): a member reports a wrong bank position or puzzle.
// One statement answers both the duplicate check and the durable daily limit (reports_reporterId_createdAt_idx): the
// viewer's reports of the last 24 h, read under a per-member transaction lock with the insert (FIX-1). The same target again → 200 `duplicate: true` with the first report's ref; the
// 21st report in 24 h → 429 `rate_limited {reason: "report_limit"}` with `Retry-After` until the oldest is a day old
// (counted from the rows, so a Neon suspend cannot reset it; `report-burst` 5 / 60 s is the route limiter). The target
// must be visible to the viewer: a mistake of theirs, or a puzzle in one of their cards, attempts or sessions; else 404.
// A mistake is named by its referenceId or by the viewer's card key (`m_…`, what the runner holds: `TrainItem` carries
// the card, not the mistake); both resolve to the mistake's referenceId, which is what is stored and deduplicated.
// The note is stored as text (rendered escaped by P12's admin queue). P10 adds the `user` / `game` branches here, the
// native apps `coach_answer` (docs/native R16: one of the viewer's own coach answers, stored as COACH_MESSAGE) and
// `shared_position` (a live share of someone else, stored as POSITION with the share code; BACKEND-COMPLIANCE.md C14).
import { Prisma } from "@repo/db";
import { newGameRef } from "@repo/db/games";
import {
  REPORT_DAILY,
  isContentReport,
  type CoachAnswerReportBody,
  type ContentReportBody,
  type GameReportBody,
  type ReportBody,
  type ReportResult,
  type SharedPositionReportBody,
  type UserReportBody,
} from "@repo/contracts/http/reports";
import { ApiError } from "@/lib/api/api-error";
import type { Viewer } from "@/lib/auth/viewer";
import { DataError } from "@/lib/data/errors";
import { asDate, at, LOCK_REPORT, memberLockSql, num, trainDeps, type TrainDeps } from "@/lib/train/db.server";

type RecentReports = { n24: number; oldest: unknown; dupRef: string | null };

/** The durable daily limit: 429 until the oldest report of the window is a day old. */
function assertDailyReports(r: RecentReports | undefined, now: Date): void {
  if (num(r?.n24) < REPORT_DAILY.limit) return;
  const oldest = asDate(r?.oldest) ?? now;
  const retryAfterSec = Math.max(1, Math.ceil((oldest.getTime() + REPORT_DAILY.windowSec * 1000 - now.getTime()) / 1000));
  throw new ApiError("rate_limited", { retryAfterSec, details: { reason: "report_limit" } });
}

const TARGET_DB = { mistake: "MISTAKE", puzzle: "PUZZLE" } as const;

// ── P10 (phase-10 plan §7.3 SYS-6, D16): player and game reports ───────────────────────────────────────────────────
// `user`: the reported player by userRef. `game`: a game the VIEWER played against `reportedUserRef`. Both store
// `reportedUserId` (P12's moderation queue reads `reports_reported_user_idx`); the 24-hour duplicate rule is "same
// reporter, same reportedUserId", and the durable 20-a-day limit is shared with P5's branch (one per-member lock).
// Live only with `account-v3` on for the viewer (off: the target is not one this handler can see → 404).

export type PlayerReportBody = UserReportBody | GameReportBody;

/** The reported user (active, by ref) and, for a game report, the game when the viewer played it against them. */
export function playerReportTargetSql(viewerId: bigint, body: PlayerReportBody): Prisma.Sql {
  const userRef = body.targetType === "user" ? body.targetRef : body.reportedUserRef;
  const game =
    body.targetType === "game"
      ? Prisma.sql`(SELECT g."referenceId" FROM games g
           JOIN game_players me ON me."gameId" = g.id AND me."userId" = ${viewerId}
           JOIN game_players them ON them."gameId" = g.id AND them."userId" = u.id
          WHERE g."referenceId" = ${body.targetRef} LIMIT 1)`
      : Prisma.sql`NULL::text`;
  return Prisma.sql`SELECT u.id, ${game} AS "gameRef" FROM users u WHERE u."referenceId" = ${userRef} AND u."isActive" LIMIT 1`;
}

/** The viewer's reports of the last 24 h (count, oldest) and an earlier report of the same player. */
export function recentPlayerReportsSql(viewerId: bigint, now: Date, reportedUserId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT count(*)::int AS n24, min("createdAt") AS oldest,
      (array_agg("referenceId" ORDER BY "createdAt") FILTER (WHERE "reportedUserId" = ${reportedUserId}
         AND "targetType" IN ('USER'::"ReportTarget", 'GAME'::"ReportTarget")))[1] AS "dupRef"
    FROM reports WHERE "reporterId" = ${viewerId} AND "createdAt" > ${at(now)} - make_interval(secs => ${REPORT_DAILY.windowSec}::int)`;
}

/** The `account-v3` check of the player branches (a seam for tests; the route passes nothing). */
export type PlayerReportFlag = (viewer: Viewer) => Promise<boolean>;
const defaultPlayerReportFlag: PlayerReportFlag = async (viewer) => {
  const { getFlags } = await import("@/lib/flags");
  return (await getFlags(viewer))["account-v3"];
};

async function createPlayerReport(
  viewer: Viewer,
  body: PlayerReportBody,
  now: Date,
  deps: TrainDeps,
  flag: PlayerReportFlag,
): Promise<{ status: 200 | 201; body: ReportResult }> {
  if (!(await flag(viewer))) throw new DataError("not_found");
  const userRef = body.targetType === "user" ? body.targetRef : body.reportedUserRef;
  if (userRef === viewer.ref) throw new ApiError("validation_failed", { message: "You can't report yourself.", details: { reason: "self" } });
  const found = (await deps.db.$queryRaw<{ id: bigint; gameRef: string | null }[]>(playerReportTargetSql(viewer.id, body)))[0];
  if (!found) throw new DataError("not_found");
  if (body.targetType === "game" && !found.gameRef) throw new DataError("not_found");
  const reportedUserId = BigInt(found.id);
  return deps.tx(async (db) => {
    await db.$queryRaw(memberLockSql(LOCK_REPORT, viewer.id));
    const r = (await db.$queryRaw<RecentReports[]>(recentPlayerReportsSql(viewer.id, now, reportedUserId)))[0];
    if (r?.dupRef) return { status: 200 as const, body: { ref: r.dupRef, duplicate: true } };
    assertDailyReports(r, now);
    const ref = newGameRef(now.getTime());
    const targetType = body.targetType === "user" ? "USER" : "GAME";
    await db.$executeRaw(Prisma.sql`INSERT INTO reports ("referenceId", "reporterId", "targetType", "targetRef", "reportedUserId", reason, note, status, "createdAt")
      VALUES (${ref}, ${viewer.id}, ${targetType}::"ReportTarget", ${body.targetRef}, ${reportedUserId}, ${body.reason.toUpperCase()}::"ReportReason",
              ${body.note ?? null}, 'OPEN', ${at(now)})`);
    return { status: 201 as const, body: { ref, duplicate: false } };
  });
}

// ── Coach answers (docs/native R16, 12-toolchain-and-stores.md §8 item 1) ──────────────────────────────────────────
const COACH_REASON_DB = { offensive: "ABUSE", wrong: "TEXT_WRONG", other: "OTHER" } as const;

/** The answer when it is one of the viewer's own conversations (`coach_messages_referenceId_key`). */
export function coachAnswerTargetSql(userId: bigint, ref: string): Prisma.Sql {
  return Prisma.sql`SELECT "referenceId" AS ref FROM coach_messages
    WHERE "referenceId" = ${ref} AND "userId" = ${userId} AND role = 'COACH' LIMIT 1`;
}

/** The viewer's reports of the last 24 h (count, oldest) and an earlier report of the same answer. */
export function recentCoachAnswerReportsSql(userId: bigint, now: Date, ref: string): Prisma.Sql {
  return Prisma.sql`SELECT count(*)::int AS n24, min("createdAt") AS oldest,
      (array_agg("referenceId" ORDER BY "createdAt") FILTER (WHERE "targetType" = 'COACH_MESSAGE'::"ReportTarget" AND "targetRef" = ${ref}))[1] AS "dupRef"
    FROM reports WHERE "reporterId" = ${userId} AND "createdAt" > ${at(now)} - make_interval(secs => ${REPORT_DAILY.windowSec}::int)`;
}

async function createCoachAnswerReport(
  viewer: Viewer,
  body: CoachAnswerReportBody,
  now: Date,
  deps: TrainDeps,
): Promise<{ status: 200 | 201; body: ReportResult }> {
  const found = (await deps.db.$queryRaw<{ ref: string }[]>(coachAnswerTargetSql(viewer.id, body.targetRef)))[0];
  if (!found) throw new DataError("not_found");
  return deps.tx(async (db) => {
    await db.$queryRaw(memberLockSql(LOCK_REPORT, viewer.id));
    const r = (await db.$queryRaw<RecentReports[]>(recentCoachAnswerReportsSql(viewer.id, now, found.ref)))[0];
    if (r?.dupRef) return { status: 200 as const, body: { ref: r.dupRef, duplicate: true } };
    assertDailyReports(r, now);
    const ref = newGameRef(now.getTime());
    await db.$executeRaw(Prisma.sql`INSERT INTO reports ("referenceId", "reporterId", "targetType", "targetRef", reason, note, status, "createdAt")
      VALUES (${ref}, ${viewer.id}, 'COACH_MESSAGE'::"ReportTarget", ${found.ref}, ${COACH_REASON_DB[body.reason]}::"ReportReason",
              ${body.note ?? null}, 'OPEN', ${at(now)})`);
    return { status: 201 as const, body: { ref, duplicate: false } };
  });
}

// ── Shared positions (docs/native/BACKEND-COMPLIANCE.md C14) ───────────────────────────────────────────────────────
// Stored as the enum's POSITION with the 8-character share code as `targetRef` (a catalogue position has a cuid there,
// so the two never meet) and the sharer as `reportedUserId`, also when the page hides their name.

/** A live shared position and who shares it (null when the account is gone). */
export function sharedPositionTargetSql(code: string): Prisma.Sql {
  return Prisma.sql`SELECT code, "ownerId" FROM shares WHERE code = ${code} AND kind = 'POSITION' AND "revokedAt" IS NULL LIMIT 1`;
}

/** The viewer's reports of the last 24 h (count, oldest) and an earlier report of the same shared position. */
export function recentSharedPositionReportsSql(userId: bigint, now: Date, code: string): Prisma.Sql {
  return Prisma.sql`SELECT count(*)::int AS n24, min("createdAt") AS oldest,
      (array_agg("referenceId" ORDER BY "createdAt") FILTER (WHERE "targetType" = 'POSITION'::"ReportTarget" AND "targetRef" = ${code}))[1] AS "dupRef"
    FROM reports WHERE "reporterId" = ${userId} AND "createdAt" > ${at(now)} - make_interval(secs => ${REPORT_DAILY.windowSec}::int)`;
}

async function createSharedPositionReport(
  viewer: Viewer,
  body: SharedPositionReportBody,
  now: Date,
  deps: TrainDeps,
): Promise<{ status: 200 | 201; body: ReportResult }> {
  const found = (await deps.db.$queryRaw<{ code: string; ownerId: bigint | null }[]>(sharedPositionTargetSql(body.targetRef)))[0];
  if (!found) throw new DataError("not_found");
  const ownerId = found.ownerId === null ? null : BigInt(found.ownerId);
  if (ownerId === viewer.id) throw new ApiError("validation_failed", { message: "You can't report your own position.", details: { reason: "self" } });
  return deps.tx(async (db) => {
    await db.$queryRaw(memberLockSql(LOCK_REPORT, viewer.id));
    const r = (await db.$queryRaw<RecentReports[]>(recentSharedPositionReportsSql(viewer.id, now, found.code)))[0];
    if (r?.dupRef) return { status: 200 as const, body: { ref: r.dupRef, duplicate: true } };
    assertDailyReports(r, now);
    const ref = newGameRef(now.getTime());
    await db.$executeRaw(Prisma.sql`INSERT INTO reports ("referenceId", "reporterId", "targetType", "targetRef", "reportedUserId", reason, note, status, "createdAt")
      VALUES (${ref}, ${viewer.id}, 'POSITION'::"ReportTarget", ${found.code}, ${ownerId}, ${body.reason.toUpperCase()}::"ReportReason",
              ${body.note ?? null}, 'OPEN', ${at(now)})`);
    return { status: 201 as const, body: { ref, duplicate: false } };
  });
}

/**
 * The stored `targetRef` of a target, as a scalar SQL expression: a puzzle's Lichess id as sent; a mistake's
 * referenceId, found by that referenceId or by the viewer's card key (`training_cards_userId_itemKey_key`, then
 * `mistakes_pkey`). NULL when the mistake is not the viewer's.
 */
export function targetRefExpr(userId: bigint, body: Pick<ContentReportBody, "targetType" | "targetRef">): Prisma.Sql {
  if (body.targetType === "puzzle") return Prisma.sql`${body.targetRef}::text`;
  return Prisma.sql`(SELECT m."referenceId" FROM mistakes m
      WHERE m."userId" = ${userId}
        AND (m."referenceId" = ${body.targetRef}
             OR m.id = (SELECT c."mistakeId" FROM training_cards c WHERE c."userId" = ${userId} AND c."itemKey" = ${body.targetRef}))
      LIMIT 1)`;
}

/** The viewer's reports of the last 24 h: count, the oldest, and an earlier report of this target. */
export function recentReportsSql(userId: bigint, now: Date, body: Pick<ContentReportBody, "targetType" | "targetRef">): Prisma.Sql {
  const target = TARGET_DB[body.targetType];
  return Prisma.sql`SELECT count(*)::int AS n24, min("createdAt") AS oldest,
      (array_agg("referenceId" ORDER BY "createdAt") FILTER (WHERE "targetType" = ${target}::"ReportTarget" AND "targetRef" = ${targetRefExpr(userId, body)}))[1] AS "dupRef"
    FROM reports WHERE "reporterId" = ${userId} AND "createdAt" > ${at(now)} - make_interval(secs => ${REPORT_DAILY.windowSec}::int)`;
}

/** Whether the viewer may report the target, and its stored `targetRef` (null when not visible). */
export function reportTargetSql(userId: bigint, body: Pick<ContentReportBody, "targetType" | "targetRef">): Prisma.Sql {
  if (body.targetType === "mistake") return Prisma.sql`SELECT ${targetRefExpr(userId, body)} AS ref`;
  const key = `p_${body.targetRef}`;
  return Prisma.sql`SELECT CASE WHEN (
      EXISTS (SELECT 1 FROM training_cards WHERE "userId" = ${userId} AND "itemKey" = ${key})
      OR EXISTS (SELECT 1 FROM training_attempts WHERE "userId" = ${userId} AND "puzzleId" = ${body.targetRef})
      OR EXISTS (SELECT 1 FROM training_sessions WHERE "userId" = ${userId}
                  AND items @> jsonb_build_object('items', jsonb_build_array(jsonb_build_object('key', ${key}::text))))
    ) THEN ${body.targetRef}::text END AS ref`;
}

export async function createReport(
  viewer: Viewer,
  body: ReportBody,
  now: Date,
  deps: TrainDeps = trainDeps(),
  playerFlag: PlayerReportFlag = defaultPlayerReportFlag,
): Promise<{ status: 200 | 201; body: ReportResult }> {
  // P10's `user` / `game` branches (phase-10 §7.3 SYS-6).
  if (body.targetType === "coach_answer") return createCoachAnswerReport(viewer, body, now, deps);
  if (body.targetType === "shared_position") return createSharedPositionReport(viewer, body, now, deps);
  if (!isContentReport(body)) return createPlayerReport(viewer, body, now, deps, playerFlag);
  const target = TARGET_DB[body.targetType];
  const visible = await deps.db.$queryRaw<{ ref: string | null }[]>(reportTargetSql(viewer.id, body));
  const targetRef = visible[0]?.ref;
  if (!targetRef) throw new DataError("not_found");
  // The duplicate rule and the durable daily limit are "read, then insert": the member's reports run one at a time
  // under a per-member transaction lock, so concurrent POSTs can neither pass 20 a day nor file the same target twice
  // (FIX-1; there is no unique key for "within 24 h").
  return deps.tx(async (db) => {
    await db.$queryRaw(memberLockSql(LOCK_REPORT, viewer.id));
    const r = (await db.$queryRaw<RecentReports[]>(recentReportsSql(viewer.id, now, body)))[0];
    if (r?.dupRef) return { status: 200 as const, body: { ref: r.dupRef, duplicate: true } };
    assertDailyReports(r, now);
    const ref = newGameRef(now.getTime());
    await db.$executeRaw(Prisma.sql`INSERT INTO reports ("referenceId", "reporterId", "targetType", "targetRef", fen, reason, note, status, "createdAt")
      VALUES (${ref}, ${viewer.id}, ${target}::"ReportTarget", ${targetRef}, ${body.fen}, ${body.reason.toUpperCase()}::"ReportReason",
              ${body.note ?? null}, 'OPEN', ${at(now)})`);
    return { status: 201 as const, body: { ref, duplicate: false } };
  });
}
