// The server-only spoiler loader (phase-08 plan §8.10, §11): `getPositionForPlay(slug)` is the ONLY reader of a
// practice position's `legendMoveUci` / `legendMoveSan` / `legendMateMove`, for PLAY-1 (create) and PLAY-4 (the reveal
// after the game ended). Its DTO is never serialised to a client before the game ends: the public DTOs
// (`PositionCard`, `PositionDetail`), the volumes and the game snapshot are separate types without those keys.
//
// One Data Cache entry per slug (tags `position:<slug>`, `positions`, `catalog-version`), Q-C4 on a miss
// (`chess_positions_slug_key`). BigInt never leaves this module (ids are strings).
import "server-only";
import { cache } from "react";
import { Prisma } from "@repo/db";
import { available } from "@repo/game-core/legend/practice-set";
import { cachedData } from "@/lib/api/context";
import { CATALOG_VERSION_TAG } from "@/lib/catalog/tags";
import { rawDb, type GamesDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { DEFAULT_POSITION_TC } from "./volumes";

export { getPositionExplanation, isMediaUrl, type ExplanationSource } from "./explanation";

type LegendSide = { id: string; slug: string | null; name: string; living: boolean } | null;

/** Everything PLAY-1/PLAY-4 need about a practice position, spoiler included. Server only. */
export type PositionForPlay = {
  /** `chess_positions.id` as a string (`BigInt(id)` for writes). */
  id: string;
  ref: string;
  slug: string;
  fen: string;
  sideToMove: "w" | "b";
  heroSide: "w" | "b";
  startPly: number;
  /** Space-separated SAN of plies 1..startPly ("" when unknown). */
  prefixSans: string;
  /** SPOILER. */
  legendMoveUci: string | null;
  /** SPOILER. */
  legendMoveSan: string | null;
  /** SPOILER: the full move number at which the source game ended in mate, else null. */
  legendMateMove: number | null;
  title: string | null;
  white: string;
  black: string;
  event: string | null;
  year: number | null;
  ecoCode: string | null;
  openingName: string | null;
  tc: { initialSeconds: number; incrementSeconds: number };
  practiceOrder: number | null;
  availableFrom: string | null;
  whiteLegend: LegendSide;
  blackLegend: LegendSide;
};

type Row = {
  id: bigint;
  ref: string;
  slug: string;
  fen: string;
  heroSide: string | null;
  startPly: number | null;
  prefixSans: string | null;
  legendMoveUci: string | null;
  legendMoveSan: string | null;
  legendMateMove: number | null;
  title: string | null;
  white: string | null;
  black: string | null;
  event: string | null;
  year: number | null;
  ecoCode: string | null;
  openingName: string | null;
  initialSec: number | null;
  incrementSec: number | null;
  practiceOrder: number | null;
  availableFrom: Date | null;
  wId: bigint | null;
  wSlug: string | null;
  wName: string | null;
  wBirth: number | null;
  wDeath: number | null;
  bId: bigint | null;
  bSlug: string | null;
  bName: string | null;
  bBirth: number | null;
  bDeath: number | null;
};

const living = (birth: number | null, death: number | null) => death === null && birth !== null && birth > 1900;

/** Q-C4: one playable position (active and verified) by slug, or null. */
export async function loadPositionForPlay(slug: string, db: Pick<GamesDb, "$queryRaw"> = rawDb(prisma)): Promise<PositionForPlay | null> {
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    SELECT p.id, p."referenceId" AS ref, p.slug, p.fen, p."heroSide", p."startPly", p."prefixSans",
           p."legendMoveUci", p."legendMoveSan", p."legendMateMove", p.title,
           COALESCE(NULLIF(p."whitePlayerName", ''), wl.name) AS white, COALESCE(NULLIF(p."blackPlayerName", ''), bl.name) AS black,
           p."tournamentName" AS event, COALESCE(p.year::int, EXTRACT(YEAR FROM p."eventDate")::int) AS year,
           p."ecoCode", p."openingName", p."defaultInitialSec" AS "initialSec", p."defaultIncrementSec" AS "incrementSec",
           p."practiceOrder", p."availableFrom",
           wl.id AS "wId", wl.slug AS "wSlug", wl.name AS "wName", wl."birthYear" AS "wBirth", wl."deathYear" AS "wDeath",
           bl.id AS "bId", bl.slug AS "bSlug", bl.name AS "bName", bl."birthYear" AS "bBirth", bl."deathYear" AS "bDeath"
      FROM chess_positions p
      LEFT JOIN legends wl ON wl.id = p."whitePlayerId"
      LEFT JOIN legends bl ON bl.id = p."blackPlayerId"
     WHERE p.slug = ${slug} AND p."isActive" AND p."verifiedAt" IS NOT NULL`);
  const r = rows[0];
  if (!r) return null;
  const sideToMove: "w" | "b" = r.fen.trim().split(/\s+/)[1] === "b" ? "b" : "w";
  const whiteLegend = r.wId !== null && r.wName ? { id: r.wId.toString(), slug: r.wSlug, name: r.wName, living: living(r.wBirth, r.wDeath) } : null;
  const blackLegend = r.bId !== null && r.bName ? { id: r.bId.toString(), slug: r.bSlug, name: r.bName, living: living(r.bBirth, r.bDeath) } : null;
  const heroSide: "w" | "b" =
    r.heroSide === "w" || r.heroSide === "b" ? r.heroSide : whiteLegend ? "w" : blackLegend ? "b" : sideToMove;
  const full = Number(r.fen.trim().split(/\s+/)[5] ?? "1");
  return {
    id: r.id.toString(),
    ref: r.ref,
    slug: r.slug,
    fen: r.fen,
    sideToMove,
    heroSide,
    startPly: r.startPly ?? (Number.isInteger(full) && full >= 1 ? full - 1 : 0) * 2 + (sideToMove === "b" ? 1 : 0),
    prefixSans: r.prefixSans ?? "",
    legendMoveUci: r.legendMoveUci,
    legendMoveSan: r.legendMoveSan,
    legendMateMove: r.legendMateMove,
    title: r.title,
    white: r.white?.trim() || "White",
    black: r.black?.trim() || "Black",
    event: r.event?.trim() || null,
    year: r.year,
    ecoCode: r.ecoCode,
    openingName: r.openingName,
    tc: {
      initialSeconds: r.initialSec ?? DEFAULT_POSITION_TC.initialSeconds,
      incrementSeconds: r.incrementSec ?? DEFAULT_POSITION_TC.incrementSeconds,
    },
    practiceOrder: r.practiceOrder,
    availableFrom: r.availableFrom ? r.availableFrom.toISOString() : null,
    whiteLegend,
    blackLegend,
  };
}

/**
 * The playable position `slug` (spoiler included), or null when it is missing, inactive or unverified — and, with
 * `opts.now` (PLAY-1 passes `ctx.now`), when its `availableFrom` is still in the future. Server only.
 */
export const getPositionForPlay = cache(async (slug: string, opts: { now?: Date } = {}): Promise<PositionForPlay | null> => {
  const position = await cachedData(() => loadPositionForPlay(slug), ["catalog-position-play", "v1", slug], {
    tags: [`position:${slug}`, "positions", CATALOG_VERSION_TAG],
    revalidate: false,
  })();
  if (!position) return null;
  if (opts.now && !available(position, opts.now)) return null;
  return position;
});
