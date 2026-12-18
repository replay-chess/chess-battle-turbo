// ADM-5 `POST /api/admin/positions/{slug}/verify` (phase-08 plan §7.4, §8.4): runs verifyPosition() (GC/legend/verify,
// pure) on the position's row — with the admin's trusted `sourcePgn` when given — and returns the issues and the
// computed columns. With `apply` and no issue it writes the computed columns, `verifiedAt` / `verifiedById`, and one
// `audit_logs` row (`ADMIN`, `position.verify`) in one transaction, then revalidates the position's tags (in the handler; see below).
// Admin only (route()'s `admin` mode: 401 signed out, 403 non-admin); `no-store`. P12 keeps it unchanged.
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { Prisma } from "@repo/db";
import { epdOf, replayPgn, verifyPosition, type OpeningHit } from "@repo/game-core/legend/verify";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { route } from "@/lib/api/route";
import { audit } from "@/lib/audit";
import { revalidateCatalogPaths } from "@/lib/admin/catalog-paths";
import { revalidateCatalog } from "@/lib/catalog/revalidate";
import { tagsFor } from "@/lib/catalog/tags";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

type PositionRow = {
  id: bigint;
  ref: string;
  slug: string;
  fen: string;
  pgn: string | null;
  heroSide: string | null;
  practiceOrder: number | null;
  legendMoveUci: string | null;
  whiteSlug: string | null;
  blackSlug: string | null;
};

/** The EPDs a score passes through (start included), for the book lookup; [] when it does not replay. */
function epdsOf(pgn: string | null | undefined): string[] {
  if (!pgn?.trim()) return [];
  try {
    const score = replayPgn(pgn);
    return [score.startFen, ...score.fens].map(epdOf);
  } catch {
    return [];
  }
}

export const POST = route(catalogEndpoints.verifyPosition, async (ctx) => {
  const db = rawDb(prisma);
  const rows = await db.$queryRaw<PositionRow[]>(Prisma.sql`
    SELECT p.id, p."referenceId" AS ref, p.slug, p.fen, p.pgn, p."heroSide", p."practiceOrder", p."legendMoveUci",
           wl.slug AS "whiteSlug", bl.slug AS "blackSlug"
      FROM chess_positions p
      LEFT JOIN legends wl ON wl.id = p."whitePlayerId"
      LEFT JOIN legends bl ON bl.id = p."blackPlayerId"
     WHERE p.slug = ${ctx.params.slug}`);
  const row = rows[0];
  if (!row) throw new ApiError("not_found", { message: "That position does not exist." });

  const sourcePgn = ctx.body.sourcePgn?.trim() ? ctx.body.sourcePgn : null;
  const epds = Array.from(new Set(epdsOf(sourcePgn ?? row.pgn)));
  const hits = epds.length
    ? await db.$queryRaw<(OpeningHit & { epd: string })[]>(Prisma.sql`
        SELECT DISTINCT ON (epd) epd, eco, name, "moveCount" FROM openings
         WHERE "isActive" AND epd IN (${Prisma.join(epds)}) ORDER BY epd, "moveCount" DESC, eco, id`)
    : [];
  const book = new Map(hits.map((h) => [h.epd, { eco: h.eco, name: h.name, moveCount: h.moveCount }]));
  const heroSide = row.heroSide === "w" || row.heroSide === "b" ? row.heroSide : null;
  const result = verifyPosition(
    { fen: row.fen, pgn: row.pgn, heroSide, practice: row.practiceOrder !== null, legendMoveUci: row.legendMoveUci, sourcePgn },
    { openingAt: (epd) => book.get(epd) ?? null },
  );
  const c = result.computed;
  const computed = {
    startPly: c.startPly,
    prefixSans: c.prefixSans,
    legendMoveUci: c.legendMoveUci,
    legendMoveSan: c.legendMoveSan,
    legendMateMove: c.legendMateMove,
    ecoCode: c.ecoCode,
    openingName: c.openingName,
  };

  let applied = false;
  if (ctx.body.apply && result.ok) {
    const viewer = ctx.viewer!;
    await prisma.$transaction(async (tx) => {
      const t = rawDb(tx);
      await t.$executeRaw(Prisma.sql`
        UPDATE chess_positions
           SET "startPly" = ${c.startPly}, "prefixSans" = ${c.prefixSans}, "legendMoveUci" = ${c.legendMoveUci},
               "legendMoveSan" = ${c.legendMoveSan}, "legendMateMove" = ${c.legendMateMove},
               "ecoCode" = ${c.ecoCode}, "openingName" = ${c.openingName},
               "verifiedAt" = ${ctx.now}, "verifiedById" = ${viewer.id}, "updatedAt" = ${ctx.now}
         WHERE id = ${row.id}`);
      await audit(t, {
        category: "ADMIN",
        action: "position.verify",
        actorKind: "ADMIN",
        actorUserId: viewer.id,
        targetType: "chess_position",
        targetId: row.slug,
        requestId: ctx.requestId,
        meta: { source: sourcePgn ? "source_pgn" : "stored_pgn", startPly: c.startPly },
        at: ctx.now,
      });
    });
    applied = true;
    // In the handler, not in route()'s after(): a revalidateTag from there is never flushed (P12 INTEGRATE-2, G1 R2).
    const verifiedTags = tagsFor({ kind: "position", slug: row.slug, whiteLegendSlug: row.whiteSlug, blackLegendSlug: row.blackSlug });
    revalidateCatalog(verifiedTags);
    // And by path: a prerendered page may hold no volume tag (P12 INTEGRATE-FULL, lib/admin/catalog-paths.ts).
    await revalidateCatalogPaths(verifiedTags);
  }
  if (!result.ok) {
    // plan §10.2: a failing verification is a warning with the slug and the issues (no PGN, no FEN).
    getRouteDeps().telemetry.captureMessage("catalog.verify_failed", {
      level: "warning",
      tags: { slug: row.slug },
      extra: { issues: result.issues.slice(0, 10).map((i) => i.slice(0, 300)) },
    });
  }
  return { ok: result.ok, issues: result.issues.map((i) => i.slice(0, 300)), computed, applied };
});
