// ADM-3a (phase-12 plan §7.3, §4.11, §5.7): the admin position list and one row, with explicit columns (never the
// explanation JSON, ADB DB-14). Keyset by id DESC (newest first, so a new draft lands on top), `limit ≤ 50`, filters
// q (title, event, players, legend names; ILIKE), status and legend (the hero legend's ref). `meta.total` on page 1
// comes from a separate count cached 60 s per filter (CA AP-38).
//
// The row's `legend` is the heroSide legend (P8: `heroSide` is the side the member plays, the legend's side); a row
// without heroSide shows whichever side links a legend, White first.
import "server-only";
import type { AdminPositionRow, AdminPositionsQuery, AdminPositionStatus } from "@repo/contracts/http/admin";
import { decodeCursor, encodeCursor } from "@repo/contracts/http/cursor";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { cachedData } from "@/lib/api/context";

export const ADMIN_POSITIONS_COUNT_TAG = "admin:positions-count";

type Db = { $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T> };

export type PositionDbRow = {
  id: bigint;
  ref: string;
  slug: string | null;
  title: string | null;
  event: string | null;
  year: number | null;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  fen: string;
  blurb: string | null;
  heroSide: string | null;
  updatedAt: Date;
  whitePlayerName: string | null;
  blackPlayerName: string | null;
  wRef: string | null;
  wSlug: string | null;
  wName: string | null;
  bRef: string | null;
  bSlug: string | null;
  bName: string | null;
};

/** The SELECT list + joins every admin position read uses (alias `p`). */
export const POSITION_SELECT = Prisma.sql`
  SELECT p.id, p."referenceId" AS ref, p.slug, p.title, p."tournamentName" AS event, p.year, p.status::text AS status, p.fen,
         p.blurb, p."heroSide", p."updatedAt", p."whitePlayerName", p."blackPlayerName",
         wl."referenceId" AS "wRef", wl.slug AS "wSlug", wl.name AS "wName",
         bl."referenceId" AS "bRef", bl.slug AS "bSlug", bl.name AS "bName"
    FROM chess_positions p
    LEFT JOIN legends wl ON wl.id = p."whitePlayerId"
    LEFT JOIN legends bl ON bl.id = p."blackPlayerId"`;

const STATUS_DB: Record<AdminPositionStatus, PositionDbRow["status"]> = { draft: "DRAFT", published: "PUBLISHED", archived: "ARCHIVED" };
const STATUS_WIRE: Record<PositionDbRow["status"], AdminPositionStatus> = { DRAFT: "draft", PUBLISHED: "published", ARCHIVED: "archived" };

const clip = (s: string | null, max: number) => (s === null ? null : s.length > max ? s.slice(0, max) : s);

/** The display title when the row has none: "White vs Black". */
export function fallbackTitle(r: Pick<PositionDbRow, "whitePlayerName" | "blackPlayerName">): string | null {
  return r.whitePlayerName && r.blackPlayerName ? clip(`${r.whitePlayerName} vs ${r.blackPlayerName}`, 80) : null;
}

export function toAdminPositionRow(r: PositionDbRow): AdminPositionRow {
  const side = r.heroSide === "w" || r.heroSide === "b" ? r.heroSide : r.wRef ? "w" : r.bRef ? "b" : null;
  const legend =
    side === "w" && r.wRef && r.wName
      ? { ref: r.wRef, slug: r.wSlug, name: clip(r.wName, 120)!, side: "w" as const }
      : side === "b" && r.bRef && r.bName
        ? { ref: r.bRef, slug: r.bSlug, name: clip(r.bName, 120)!, side: "b" as const }
        : null;
  const stm = r.fen.split(" ")[1] === "b" ? "b" : "w";
  return {
    ref: r.ref,
    slug: r.slug,
    title: clip(r.title, 80) ?? fallbackTitle(r),
    event: clip(r.event, 80),
    legend,
    year: r.year,
    status: STATUS_WIRE[r.status],
    fen: clip(r.fen, 100)!,
    sideToMove: stm,
    blurb: clip(r.blurb, 280),
    version: r.updatedAt.getTime(),
  };
}

function filtersSql(q: Pick<AdminPositionsQuery, "q" | "status" | "legend">): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (q.status) parts.push(Prisma.sql`p.status = ${STATUS_DB[q.status]}::"PositionStatus"`);
  if (q.legend) {
    parts.push(Prisma.sql`((p."heroSide" = 'w' AND wl."referenceId" = ${q.legend}) OR (p."heroSide" = 'b' AND bl."referenceId" = ${q.legend})
                         OR (p."heroSide" IS NULL AND (wl."referenceId" = ${q.legend} OR bl."referenceId" = ${q.legend})))`);
  }
  if (q.q) {
    const like = `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    parts.push(Prisma.sql`(p.title ILIKE ${like} OR p."tournamentName" ILIKE ${like} OR p."whitePlayerName" ILIKE ${like}
                          OR p."blackPlayerName" ILIKE ${like} OR wl.name ILIKE ${like} OR bl.name ILIKE ${like} OR p.slug ILIKE ${like})`);
  }
  return parts.length ? Prisma.sql`WHERE ${Prisma.join(parts, " AND ")}` : Prisma.empty;
}

export type AdminPositionsPage = { items: AdminPositionRow[]; nextCursor: string | null };

/** `listAdminPositions(filters, cursor)`. */
export async function listAdminPositions(db: Db, query: AdminPositionsQuery): Promise<AdminPositionsPage> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 50);
  let after: Prisma.Sql = Prisma.empty;
  if (query.cursor) {
    const parts = decodeCursor<[string]>(query.cursor, 1);
    if (!parts || !/^\d+$/.test(String(parts[0]))) throw new ApiError("validation_failed", { fields: { cursor: "invalid_cursor" } });
    after = Prisma.sql`p.id < ${BigInt(parts[0])}`;
  }
  const where = filtersSql(query);
  const keyset = query.cursor ? (where === Prisma.empty ? Prisma.sql`WHERE ${after}` : Prisma.sql`AND ${after}`) : Prisma.empty;
  const rows = await db.$queryRaw<PositionDbRow[]>(Prisma.sql`${POSITION_SELECT} ${where} ${keyset} ORDER BY p.id DESC LIMIT ${limit + 1}`);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page.map(toAdminPositionRow), nextCursor: rows.length > limit && last ? encodeCursor([last.id.toString()]) : null };
}

/** The filtered count for `meta.total` (page 1 only). */
export async function countAdminPositions(db: Db, query: Pick<AdminPositionsQuery, "q" | "status" | "legend">): Promise<number> {
  const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM chess_positions p
      LEFT JOIN legends wl ON wl.id = p."whitePlayerId"
      LEFT JOIN legends bl ON bl.id = p."blackPlayerId" ${filtersSql(query)}`);
  return Number(rows[0]?.n ?? 0);
}

/** The count through the Data Cache (60 s per filter set; tag `admin:positions-count`). */
export function cachedAdminPositionsCount(db: Db, query: Pick<AdminPositionsQuery, "q" | "status" | "legend">): Promise<number> {
  const key = ["admin-positions-count", query.q ?? "", query.status ?? "", query.legend ?? ""];
  return cachedData(() => countAdminPositions(db, query), key, { tags: [ADMIN_POSITIONS_COUNT_TAG], revalidate: 60 })();
}

/** One row by ref (any status), or null. */
export async function getAdminPositionRow(db: Db, ref: string): Promise<PositionDbRow | null> {
  const rows = await db.$queryRaw<PositionDbRow[]>(Prisma.sql`${POSITION_SELECT} WHERE p."referenceId" = ${ref}`);
  return rows[0] ?? null;
}
