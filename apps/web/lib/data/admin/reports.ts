// ADM-12 (phase-12 plan §4.15, §7.3): P5's `reports` table (one table for every report kind, CS R-02) by status, newest
// first, keyset by (createdAt, id), with a short label of what was reported and the reporter as a `PersonLite` (null
// when the reporter deleted their account). One statement per page; labels come from LEFT JOINs on the target's own
// table (a username, a position title, a shared position's sharer and note, a lesson title, the start of a reported
// coach answer), else the kind and a short ref. Never an email.
import "server-only";
import type { AdminReportsQuery, ReportRow } from "@repo/contracts/http/admin";
import { decodeCursor, encodeCursor } from "@repo/contracts/http/cursor";
import { Prisma } from "@repo/db";
import { personLite } from "@repo/domain/tournaments/dto";
import { ApiError } from "@/lib/api/api-error";

type Db = { $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T> };

type TargetDb = "USER" | "GAME" | "MISTAKE" | "PUZZLE" | "LESSON" | "POSITION" | "COACH_MESSAGE";
type StatusDb = "OPEN" | "ACTIONED" | "DISMISSED";

export type ReportDbRow = {
  id: bigint;
  ref: string;
  targetType: TargetDb;
  targetRef: string;
  reason: string;
  note: string | null;
  status: StatusDb;
  createdAt: Date;
  reportedUserId: bigint | null;
  reportedRef: string | null;
  reportedUsername: string | null;
  reportedName: string | null;
  positionTitle: string | null;
  /** A reported shared position (`targetRef` = its share code): the note it shows, null without one. */
  shareNote?: string | null;
  /** A reported game's players as the game row names them (deleted players read "Deleted player"). */
  gameWhite?: string | null;
  gameBlack?: string | null;
  lessonTitle: string | null;
  /** The start of a reported coach answer (docs/native R16): its reporter sent it for review. */
  coachText?: string | null;
  rRef: string | null;
  rUsername: string | null;
  rDisplayName: string | null;
  rName: string | null;
  rAvatar: string | null;
  rPicture: string | null;
};

export const REPORT_SELECT = Prisma.sql`
  SELECT r.id, r."referenceId" AS ref, r."targetType"::text AS "targetType", r."targetRef", r.reason::text AS reason, r.note,
         r.status::text AS status, r."createdAt", r."reportedUserId",
         ru."referenceId" AS "reportedRef", ru.username AS "reportedUsername", COALESCE(ru."displayName", ru.name) AS "reportedName",
         cp.title AS "positionTitle", sh.note AS "shareNote", ls.title AS "lessonTitle", g."whiteName" AS "gameWhite", g."blackName" AS "gameBlack",
         left(COALESCE(cm.text, (SELECT string_agg(s->>'t', ' ' ORDER BY ord)
                                   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(cm.sentences->'items') = 'array' THEN cm.sentences->'items' ELSE '[]'::jsonb END)
                                        WITH ORDINALITY AS e(s, ord)), cm.fallback->>'text'), 200) AS "coachText",
         rp."referenceId" AS "rRef", rp.username AS "rUsername", rp."displayName" AS "rDisplayName", rp.name AS "rName",
         rp."avatarUrl" AS "rAvatar", rp."profilePictureUrl" AS "rPicture"
    FROM reports r
    LEFT JOIN users ru ON ru.id = r."reportedUserId"
    LEFT JOIN chess_positions cp ON r."targetType" = 'POSITION' AND cp."referenceId" = r."targetRef"
    LEFT JOIN shares sh ON r."targetType" = 'POSITION' AND sh.code = r."targetRef"
    LEFT JOIN lessons ls ON r."targetType" = 'LESSON' AND (ls."referenceId" = r."targetRef" OR ls.slug = r."targetRef")
    LEFT JOIN games g ON r."targetType" = 'GAME' AND g."referenceId" = r."targetRef"
    LEFT JOIN coach_messages cm ON r."targetType" = 'COACH_MESSAGE' AND cm."referenceId" = r."targetRef"
    LEFT JOIN users rp ON rp.id = r."reporterId"`;

const KIND_LABEL: Record<TargetDb, string> = {
  USER: "Player",
  GAME: "Game",
  MISTAKE: "Mistake",
  PUZZLE: "Puzzle",
  LESSON: "Lesson",
  POSITION: "Position",
  COACH_MESSAGE: "Coach message",
};

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** A shared position reads as who shared it and the note ("lucena_now: “Find what I missed”"); null when neither is known. */
function sharedPositionLabel(sharer: string | null, note: string | null): string | null {
  if (!note) return sharer ? `Shared by ${sharer}` : null;
  return sharer ? `${sharer}: “${note}”` : `“${note}”`;
}

/** What the Reported column shows (≤ 80 characters, never an email). */
export function targetLabelOf(r: ReportDbRow): string {
  const safe = (s: string | null) => (s && !s.includes("@") ? s.trim() : null);
  const named =
    r.targetType === "USER"
      ? safe(r.reportedUsername) ?? safe(r.reportedName)
      : r.targetType === "POSITION"
        ? safe(r.positionTitle) ?? sharedPositionLabel(safe(r.reportedUsername) ?? safe(r.reportedName), safe(r.shareNote ?? null))
        : r.targetType === "LESSON"
          ? safe(r.lessonTitle)
          : r.targetType === "COACH_MESSAGE" && safe(r.coachText ?? null)
            ? safe(r.coachText ?? null)
          : r.targetType === "GAME" && safe(r.gameWhite ?? null) && safe(r.gameBlack ?? null)
            ? // A game is named by its players, not a truncated reference (verify-1-cycle-2 UI 7).
              `${safe(r.gameWhite ?? null)} vs ${safe(r.gameBlack ?? null)}`
            : null;
  if (named) return clip(named, 80);
  const short = r.targetRef.length > 12 ? `${r.targetRef.slice(0, 10)}…` : r.targetRef;
  return clip(`${KIND_LABEL[r.targetType]} ${safe(short) ?? ""}`.trim(), 80);
}

export function toReportRow(r: ReportDbRow): ReportRow {
  return {
    ref: r.ref,
    targetType: r.targetType.toLowerCase() as ReportRow["targetType"],
    // A user report points at the player's ref (the reportedUserId's row) when it still exists.
    targetRef: (r.targetType === "USER" && r.reportedRef ? r.reportedRef : r.targetRef).slice(0, 100),
    targetLabel: targetLabelOf(r),
    reason: r.reason.toLowerCase() as ReportRow["reason"],
    note: r.note === null ? null : r.note.slice(0, 500),
    reporter: r.rRef
      ? personLite({ ref: r.rRef, username: r.rUsername, udn: r.rDisplayName, name: r.rName, snap: null, avatar: r.rAvatar, picture: r.rPicture, rating: null })
      : null,
    status: r.status.toLowerCase() as ReportRow["status"],
    createdAt: r.createdAt.toISOString(),
  };
}

export type ReportsPage = { items: ReportRow[]; nextCursor: string | null };

/** `listReports({status}, cursor)` (§5.7). */
export async function listReports(db: Db, query: AdminReportsQuery): Promise<ReportsPage> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  let after: Prisma.Sql = Prisma.empty;
  if (query.cursor) {
    const parts = decodeCursor<[string, string]>(query.cursor, 2);
    if (!parts || typeof parts[0] !== "string" || Number.isNaN(Date.parse(parts[0])) || !/^\d+$/.test(String(parts[1]))) {
      throw new ApiError("validation_failed", { fields: { cursor: "invalid_cursor" } });
    }
    after = Prisma.sql`AND (r."createdAt", r.id) < (${new Date(parts[0])}, ${BigInt(parts[1])})`;
  }
  const status = (query.status ?? "open").toUpperCase();
  const rows = await db.$queryRaw<ReportDbRow[]>(Prisma.sql`
    ${REPORT_SELECT}
     WHERE r.status = ${status}::"ReportStatus" ${after}
     ORDER BY r."createdAt" DESC, r.id DESC
     LIMIT ${limit + 1}`);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(toReportRow),
    nextCursor: rows.length > limit && last ? encodeCursor([last.createdAt.toISOString(), last.id.toString()]) : null,
  };
}

export async function getReportRow(db: Db, ref: string): Promise<ReportDbRow | null> {
  const rows = await db.$queryRaw<ReportDbRow[]>(Prisma.sql`${REPORT_SELECT} WHERE r."referenceId" = ${ref}`);
  return rows[0] ?? null;
}
