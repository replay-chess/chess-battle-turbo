// ADM-2 (phase-12 plan §7.3, §4.10, D12-3): the dashboard's Recent activity, newest first, from `audit_logs`
// (categories TOURNAMENT, BILLING, CONTENT, ACCOUNT, MODERATION, SYSTEM), keyset-paged by (at, id), each row formatted
// by lib/admin/activity-format.ts. One statement per page: the actor's and a `user` target's usernames come from LEFT
// JOINs (never an email; deleted users read "a member").
import "server-only";
import type { ActivityQuery, ActivityRow } from "@repo/contracts/http/admin";
import { decodeCursor, encodeCursor } from "@repo/contracts/http/cursor";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { ACTIVITY_CATEGORIES, formatActivity, type AuditCategoryDb } from "@/lib/admin/activity-format";

type Db = { $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T> };

type Row = {
  id: bigint;
  at: Date;
  category: AuditCategoryDb;
  action: string;
  targetType: string | null;
  targetId: string | null;
  meta: unknown;
  actorUsername: string | null;
  targetUsername: string | null;
};

export type ActivityPage = { items: ActivityRow[]; nextCursor: string | null };

function afterOf(cursor: string | undefined): Prisma.Sql {
  if (!cursor) return Prisma.empty;
  const parts = decodeCursor<[string, string]>(cursor, 2);
  if (!parts || typeof parts[0] !== "string" || Number.isNaN(Date.parse(parts[0])) || !/^\d+$/.test(String(parts[1]))) {
    throw new ApiError("validation_failed", { fields: { cursor: "invalid_cursor" } });
  }
  return Prisma.sql`AND (a.at, a.id) < (${new Date(parts[0])}, ${BigInt(parts[1])})`;
}

/** `listActivity(filters, cursor)` (§5.7). */
export async function listActivity(db: Db, query: Pick<ActivityQuery, "category" | "cursor" | "limit">): Promise<ActivityPage> {
  const categories: readonly AuditCategoryDb[] = query.category
    ? [query.category.toUpperCase() as AuditCategoryDb]
    : ACTIVITY_CATEGORIES;
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 50);
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    SELECT a.id, a.at, a.category::text AS category, a.action, a."targetType", a."targetId", a.meta,
           actor.username AS "actorUsername", target.username AS "targetUsername"
      FROM audit_logs a
      LEFT JOIN users actor ON actor.id = a."actorUserId"
      LEFT JOIN users target ON a."targetType" = 'user' AND target."referenceId" = a."targetId"
     WHERE a.category IN (${Prisma.join(categories.map((c) => Prisma.sql`${c}::"AuditCategory"`))}) ${afterOf(query.cursor)}
     ORDER BY a.at DESC, a.id DESC
     LIMIT ${limit + 1}`);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => formatActivity(r)),
    nextCursor: rows.length > limit && last ? encodeCursor([last.at.toISOString(), last.id.toString()]) : null,
  };
}
