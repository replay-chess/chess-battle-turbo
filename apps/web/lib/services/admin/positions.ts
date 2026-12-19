// Admin position writes (phase-12 plan §7.3 ADM-3b, ADM-4a/b, ADM-10; §8.10; CS fix 12.4). `upsertPosition()` is the
// ONE writer of `chess_positions` rows from the admin console and the scraper import:
//
// - The FEN passes `validateFenStrict()` (§8.10) → 422 `illegal_position` whose message (and `fields.fen`) is the exact
//   editor copy, `details.rule` the check's name. `sideToMove` is derived from the FEN, never trusted from the caller.
// - A FEN another row holds → 409 `conflict {reason: "fen_taken", ref, title}` (pre-checked in the transaction; a race
//   on `chess_positions_fen_key` maps to the same answer).
// - Status and `isActive` move together in the same statement: published → PUBLISHED + true; draft → DRAFT + false;
//   archive → ARCHIVED + false. P8's catalogue queries filter on `isActive`, so an archived or draft row leaves the
//   public list. `verifiedAt` stays P8's (only ADM-5 sets it).
// - `legendRef` + `heroSide` write `heroSide` and the matching `whitePlayerId` / `blackPlayerId`; the other side's
//   link is untouched. `legendRef: null` clears the hero side's link.
// - A row gets its public slug when it is first published (P8's positionSlugBase: players + year, else the title).
// - Updates need `If-Match` (412 on a stale version); every write bumps `updatedAt` (the next version).
//
// The caller audits, emits `admin_action` and purges `tagsFor(position)` for the old and the new legend links.
import "server-only";
import type { AdminPositionRow, PositionCreate, PositionPatch } from "@repo/contracts/http/admin";
import { Prisma } from "@repo/db";
import { newGameRef } from "@repo/db/games";
import { ApiError } from "@/lib/api/api-error";
import { prismaCodeOf } from "@/lib/api/prisma-errors";
import { loadFenEngine, START_FEN, storedSideOf, validateFenStrict, type FenEngine } from "@/lib/admin/fen";
import { bumpedUpdatedAtSql, staleVersion, versionSql } from "@/lib/admin/if-match";
import { tagsFor, dedupeTags } from "@/lib/catalog/tags";
import { positionSlugBase, uniqueSlug } from "@/lib/catalog/slug";
import { getAdminPositionRow, toAdminPositionRow, type PositionDbRow } from "@/lib/data/admin/positions";

export type Tx = {
  $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T>;
  $executeRaw(query: Prisma.Sql): PromiseLike<number>;
};

/** Fields only the scraper import sets (ADM-10); the admin console never sends them. */
export type PositionImportExtras = {
  pgn?: string | null;
  moveNumber?: number | null;
  whitePlayerName?: string | null;
  blackPlayerName?: string | null;
  whitePlayerId?: bigint | null;
  blackPlayerId?: bigint | null;
  tournamentName?: string | null;
  eventDate?: Date | null;
  gameMetadata?: unknown;
  positionType?: string | null;
  positionContext?: unknown;
  sourceType?: string;
  sourceMetadata?: unknown;
  featured?: boolean;
};

export type UpsertPositionInput =
  | { mode: "create"; body: PositionCreate; extras?: PositionImportExtras }
  | { mode: "update"; ref: string; version: number; body: PositionPatch };

export type PositionWriteResult = {
  row: AdminPositionRow;
  id: bigint;
  /** The catalogue tags to purge: the position's, the old and the new legend links'. */
  tags: string[];
  /** The field names the write changed (audit meta, `admin_action.fields`). */
  fields: string[];
  created: boolean;
};

let engine: FenEngine | null = null;
async function fenEngine(): Promise<FenEngine> {
  return (engine ??= await loadFenEngine());
}

/** True for a unique violation from a Prisma call or a raw statement. */
export function isUniqueViolation(err: unknown): boolean {
  if (prismaCodeOf(err) === "P2002") return true;
  const meta = (err as { meta?: { code?: unknown } } | null)?.meta;
  if (meta && meta.code === "23505") return true;
  return err instanceof Error && /23505|duplicate key value/.test(err.message);
}

async function fenTaken(tx: Tx, fen: string, exceptId: bigint | null): Promise<ApiError | null> {
  const rows = await tx.$queryRaw<{ ref: string; title: string | null; white: string | null; black: string | null }[]>(Prisma.sql`
    SELECT "referenceId" AS ref, title, "whitePlayerName" AS white, "blackPlayerName" AS black
      FROM chess_positions WHERE fen = ${fen} ${exceptId === null ? Prisma.empty : Prisma.sql`AND id <> ${exceptId}`} LIMIT 1`);
  const hit = rows[0];
  if (!hit) return null;
  const title = hit.title ?? (hit.white && hit.black ? `${hit.white} vs ${hit.black}` : "another position");
  return new ApiError("conflict", {
    message: `This position already exists: ${title}.`,
    fields: { fen: `This position already exists: ${title}.` },
    details: { reason: "fen_taken", ref: hit.ref, title },
  });
}

async function checkedFen(raw: string): Promise<{ fen: string; side: "w" | "b" }> {
  const result = validateFenStrict(raw, await fenEngine());
  if (!result.ok) throw new ApiError("illegal_position", { message: result.message, fields: { fen: result.message }, details: { rule: result.rule } });
  return { fen: result.fen, side: result.sideToMove };
}

async function legendIdOf(tx: Tx, ref: string): Promise<{ id: bigint; slug: string | null }> {
  const rows = await tx.$queryRaw<{ id: bigint; slug: string | null }[]>(Prisma.sql`SELECT id, slug FROM legends WHERE "referenceId" = ${ref}`);
  if (!rows[0]) throw new ApiError("validation_failed", { fields: { legendRef: "That legend does not exist." } });
  return rows[0];
}

async function slugFor(tx: Tx, base: string): Promise<string> {
  const like = `${base.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const taken = await tx.$queryRaw<{ slug: string }[]>(Prisma.sql`SELECT slug FROM chess_positions WHERE slug LIKE ${like}`);
  return uniqueSlug(base, new Set(taken.map((t) => t.slug)));
}

const statusSql = (status: "draft" | "published") =>
  status === "published"
    ? Prisma.sql`status = 'PUBLISHED'::"PositionStatus", "isActive" = true`
    : Prisma.sql`status = 'DRAFT'::"PositionStatus", "isActive" = false`;

function positionTags(row: PositionDbRow): string[] {
  return tagsFor({ kind: "position", slug: row.slug, whiteLegendSlug: row.wSlug, blackLegendSlug: row.bSlug });
}

/** The start position, or (when a draft already holds it) the same position with the next move number. */
async function freeStartFen(tx: Tx): Promise<string> {
  for (let move = 1; move <= 99; move++) {
    const fen = START_FEN.replace(/ 1$/, ` ${move}`);
    const rows = await tx.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM chess_positions WHERE fen = ${fen}`);
    if (!rows[0]?.n) return fen;
  }
  throw new ApiError("conflict", { details: { reason: "fen_taken" }, message: "Too many untitled drafts. Edit one of them first." });
}

async function create(tx: Tx, body: PositionCreate, extras: PositionImportExtras | undefined, now: Date): Promise<PositionWriteResult> {
  const { fen, side } = body.fen ? await checkedFen(body.fen) : { fen: await freeStartFen(tx), side: "w" as const };
  const taken = await fenTaken(tx, fen, null);
  if (taken) throw taken;
  const status = body.status ?? "draft";
  const heroSide = body.heroSide ?? (body.legendRef ? "w" : null);
  const legend = body.legendRef ? await legendIdOf(tx, body.legendRef) : null;
  const whitePlayerId = legend && heroSide === "w" ? legend.id : (extras?.whitePlayerId ?? null);
  const blackPlayerId = legend && heroSide === "b" ? legend.id : (extras?.blackPlayerId ?? null);
  const slug =
    status === "published"
      ? await slugFor(
          tx,
          positionSlugBase({
            whitePlayerName: extras?.whitePlayerName ?? null,
            blackPlayerName: extras?.blackPlayerName ?? null,
            year: body.year ?? null,
            title: body.title ?? null,
            tournamentName: extras?.tournamentName ?? null,
          }),
        )
      : null;
  const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
  const ref = newRef();
  let id: bigint;
  try {
    const rows = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO chess_positions ("referenceId", fen, "sideToMove", title, year, blurb, "heroSide", "whitePlayerId", "blackPlayerId",
                                   status, "isActive", slug, pgn, "moveNumber", "whitePlayerName", "blackPlayerName",
                                   "tournamentName", "eventDate", "gameMetadata", "positionType", "positionContext", "sourceType",
                                   "sourceMetadata", featured, "timesPlayed", "createdAt", "updatedAt")
      VALUES (${ref}, ${fen}, ${storedSideOf(side)}, ${body.title || null}, ${body.year ?? null}, ${body.blurb || null}, ${heroSide},
              ${whitePlayerId}, ${blackPlayerId}, ${status === "published" ? "PUBLISHED" : "DRAFT"}::"PositionStatus", ${status === "published"},
              ${slug}, ${extras?.pgn ?? null}, ${extras?.moveNumber ?? null}, ${extras?.whitePlayerName ?? null}, ${extras?.blackPlayerName ?? null},
              ${extras?.tournamentName ?? null}, ${extras?.eventDate ?? null}, ${json(extras?.gameMetadata)}::jsonb, ${extras?.positionType ?? null},
              ${json(extras?.positionContext)}::jsonb, ${extras?.sourceType ?? "admin"}, ${json(extras?.sourceMetadata)}::jsonb,
              ${extras?.featured ?? false}, 0, ${now}, ${now})
      RETURNING id`);
    id = rows[0]!.id;
  } catch (err) {
    if (isUniqueViolation(err)) throw (await fenTaken(tx, fen, null)) ?? new ApiError("conflict", { details: { reason: "fen_taken" } });
    throw err;
  }
  const row = (await getAdminPositionRow(tx, ref))!;
  const fields = Object.keys(body).filter((k) => (body as Record<string, unknown>)[k] !== undefined);
  return { row: toAdminPositionRow(row), id, tags: positionTags(row), fields, created: true };
}

async function update(tx: Tx, ref: string, version: number, body: PositionPatch, now: Date): Promise<PositionWriteResult> {
  const locked = await tx.$queryRaw<{ id: bigint; version: bigint; heroSide: string | null; status: string; slug: string | null }[]>(Prisma.sql`
    SELECT p.id, ${versionSql("p")} AS version, p."heroSide", p.status::text AS status, p.slug
      FROM chess_positions p WHERE p."referenceId" = ${ref} FOR UPDATE`);
  const current = locked[0];
  if (!current) throw new ApiError("not_found", { message: "That position does not exist." });
  if (Number(current.version) !== version) throw staleVersion(Number(current.version));
  const before = (await getAdminPositionRow(tx, ref))!;

  const sets: Prisma.Sql[] = [];
  const fields: string[] = [];
  if (body.fen !== undefined) {
    const { fen, side } = await checkedFen(body.fen);
    if (fen !== before.fen) {
      const taken = await fenTaken(tx, fen, current.id);
      if (taken) throw taken;
      sets.push(Prisma.sql`fen = ${fen}, "sideToMove" = ${storedSideOf(side)}`);
      fields.push("fen");
    }
  }
  if (body.title !== undefined) {
    sets.push(Prisma.sql`title = ${body.title || null}`);
    fields.push("title");
  }
  if (body.year !== undefined) {
    sets.push(Prisma.sql`year = ${body.year}`);
    fields.push("year");
  }
  if (body.blurb !== undefined) {
    sets.push(Prisma.sql`blurb = ${body.blurb || null}`);
    fields.push("blurb");
  }
  const side = body.heroSide ?? (current.heroSide === "w" || current.heroSide === "b" ? current.heroSide : "w");
  if (body.heroSide !== undefined) {
    sets.push(Prisma.sql`"heroSide" = ${body.heroSide}`);
    fields.push("heroSide");
  }
  if (body.legendRef !== undefined) {
    const id = body.legendRef === null ? null : (await legendIdOf(tx, body.legendRef)).id;
    sets.push(side === "w" ? Prisma.sql`"whitePlayerId" = ${id}` : Prisma.sql`"blackPlayerId" = ${id}`);
    if (body.heroSide === undefined && body.legendRef !== null && current.heroSide === null) sets.push(Prisma.sql`"heroSide" = ${side}`);
    fields.push("legendRef");
  }
  if (body.status !== undefined) {
    sets.push(statusSql(body.status));
    fields.push("status");
    if (body.status === "published" && !current.slug) {
      const slug = await slugFor(
        tx,
        positionSlugBase({
          whitePlayerName: before.whitePlayerName,
          blackPlayerName: before.blackPlayerName,
          year: body.year !== undefined ? body.year : before.year,
          title: body.title !== undefined ? body.title : before.title,
          tournamentName: before.event,
        }),
      );
      sets.push(Prisma.sql`slug = ${slug}`);
    }
  }
  sets.push(Prisma.sql`"updatedAt" = ${bumpedUpdatedAtSql("p", now)}`);
  try {
    await tx.$executeRaw(Prisma.sql`UPDATE chess_positions p SET ${Prisma.join(sets, ", ")} WHERE p.id = ${current.id}`);
  } catch (err) {
    if (isUniqueViolation(err) && body.fen) throw (await fenTaken(tx, body.fen, current.id)) ?? new ApiError("conflict", { details: { reason: "fen_taken" } });
    throw err;
  }
  const after = (await getAdminPositionRow(tx, ref))!;
  return { row: toAdminPositionRow(after), id: current.id, tags: dedupeTags(positionTags(before), positionTags(after)), fields, created: false };
}

/** ADM-3b / ADM-4a / ADM-10: the one writer (see the header). Run it inside a transaction. */
export async function upsertPosition(tx: Tx, input: UpsertPositionInput, now: Date): Promise<PositionWriteResult> {
  return input.mode === "create" ? create(tx, input.body, input.extras, now) : update(tx, input.ref, input.version, input.body, now);
}

/** ADM-4b: `status = ARCHIVED`, `isActive = false` (the row is kept; games that used it keep it). */
export async function archivePosition(tx: Tx, ref: string, now: Date): Promise<{ id: bigint; title: string | null; tags: string[] }> {
  const before = await getAdminPositionRow(tx, ref);
  if (!before) throw new ApiError("not_found", { message: "That position does not exist." });
  await tx.$executeRaw(Prisma.sql`
    UPDATE chess_positions p SET status = 'ARCHIVED'::"PositionStatus", "isActive" = false, "updatedAt" = ${bumpedUpdatedAtSql("p", now)}
     WHERE p.id = ${before.id}`);
  return { id: before.id, title: toAdminPositionRow(before).title, tags: positionTags(before) };
}

/** A ref in the wire `Ref` shape for raw inserts (Prisma's @default(cuid()) only runs through the client). */
export const newRef = (): string => newGameRef();
