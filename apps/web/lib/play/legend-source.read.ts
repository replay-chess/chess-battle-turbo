// The legend-position reads behind `legend-source.ts` (phase-09 plan §2.3 row P8, §4.1, §8.3; P9 interface-check §6).
// Server code with an injected client (the cached wrappers pass lib/prisma; the integration test passes its own), so
// it carries no `server-only` marker and no global client. Phase 8 replaces all of it (p8-swap.patch deletes this
// file); until then it reads today's `chess_positions` + `legends` rows, ONE statement per call:
//
// - practice set = active positions with a legal FEN and at least one linked, active legend (the design positions of
//   `seed:content` locally; the old-prod legend positions on dev), in the design order (P8 §6.6 `practiceOrder`), then
//   `createdAt`, at most 50;
// - slug = `ChessPosition.referenceId`; heroSide = the legend on the side to move, else the linked legend's side;
// - the game fields (`startPly`, the "Game starts here" prefix, the header and the position card) come from P2's own
//   writer helpers (`startPlyOf`, `metaForPosition`), so they equal what POST /api/games writes for the position;
// - public cards and details never carry `pgn` or `legendMove*`; only `readPositionForPlay` (server-only DTO) does.
//
// Every value is JSON-safe (no bigint, no Date): the wrappers keep it in the Next Data Cache.
import { Prisma } from "@repo/db";
import { startPlyOf } from "@repo/db/games";
import type { GameMetaV1Input } from "@repo/db/json";
import type { Side } from "@repo/contracts/socket/game";
import { Chess } from "chess.js";
import type { GamesDb } from "@/lib/games/snapshot.server";
import { fenSide, metaForPosition, prefixFromPgn, sideOf, type StartPosition } from "@/lib/games/start.server";
import type { LegendRef, PositionCard, PositionDetail, PositionTc, PracticePositions } from "./legend-play";

/** At most this many cards reach the hub (P8 `positionsVolume` practice set: ≤ 50). */
export const PRACTICE_LIMIT = 50;
/** Rows read before the FEN check drops illegal ones (the practice set is tens of rows). */
const PRACTICE_SCAN = 200;
/** P9 `PositionSlug` (covers today's cuid refs and P8's kebab slugs). */
export const POSITION_SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
/** P8 `PositionTheme`. */
const THEME = /^[a-z][a-zA-Z]{2,30}$/;

const DEFAULT_TC: PositionTc = { initialSeconds: 300, incrementSeconds: 3 };
const tc = (minutes: number, inc: number): PositionTc => ({ initialSeconds: minutes * 60, incrementSeconds: inc });

/**
 * Phase 8's editorial order and default time controls for the design positions (phase-08 plan §6.6), keyed by the
 * FEN's first four fields. P8 stores them as `practiceOrder` / `defaultInitialSeconds`; today's rows have no such
 * columns. A row outside this table gets no order (after the ordered ones, by `createdAt`) and 5+3.
 */
const DESIGN_ORDER: Readonly<Record<string, { order: number | null; tc: PositionTc }>> = {
  "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - -": { order: 1, tc: tc(5, 3) }, // kasparov-topalov-1999
  "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - -": { order: 2, tc: tc(5, 3) }, // byrne-fischer-1956
  "rnb1k1nr/p2p1ppp/8/1pbN1N1P/4PBP1/3P1Q2/PqP5/R4KR1 w kq -": { order: 3, tc: tc(10, 0) }, // anderssen-kieseritzky-1851
  "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - -": { order: 4, tc: tc(3, 2) }, // topalov-shirov-1998
  "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq -": { order: 5, tc: tc(5, 3) }, // opera-game
  "r1bq1b1r/ppN2kpp/5N2/3pp3/2BnP3/4pQ2/PPP2PPP/R3K2R w KQ -": { order: null, tc: tc(10, 0) }, // morphy-anderssen-1858-game-9
  "4r1k1/p1pb1ppp/Qbp1r3/8/1P6/2Pq1B2/R2P1PPP/2B2RK1 b - -": { order: null, tc: tc(5, 3) }, // paulsen-morphy-1857
};

export const fenKey = (fen: string): string => fen.trim().split(/\s+/).slice(0, 4).join(" ");

/** One `chess_positions` row with its legends (the statement below). */
export type LegendPositionRow = {
  id: string;
  referenceId: string;
  fen: string;
  sideToMove: string;
  pgn: string | null;
  moveNumber: number | null;
  whitePlayerName: string | null;
  blackPlayerName: string | null;
  whitePlayerId: string | null;
  blackPlayerId: string | null;
  tournamentName: string | null;
  eventDate: Date | null;
  positionType: string | null;
  positionContext: unknown;
  gameMetadata: unknown;
  hasExplanation: boolean;
  createdAt: Date;
  wlRef: string | null;
  wlName: string | null;
  wlBorn: number | null;
  wlDied: number | null;
  blRef: string | null;
  blName: string | null;
  blBorn: number | null;
  blDied: number | null;
};

const COLUMNS = Prisma.sql`
  p.id::text AS id, p."referenceId", p.fen, p."sideToMove", p.pgn, p."moveNumber",
  p."whitePlayerName", p."blackPlayerName", p."whitePlayerId"::text AS "whitePlayerId",
  p."blackPlayerId"::text AS "blackPlayerId", p."tournamentName", p."eventDate", p."positionType",
  p."positionContext", p."gameMetadata", (p.explanation IS NOT NULL) AS "hasExplanation", p."createdAt",
  wl."referenceId" AS "wlRef", wl.name AS "wlName", wl."birthYear" AS "wlBorn", wl."deathYear" AS "wlDied",
  bl."referenceId" AS "blRef", bl.name AS "blName", bl."birthYear" AS "blBorn", bl."deathYear" AS "blDied"`;

const FROM = Prisma.sql`
  FROM chess_positions p
  LEFT JOIN legends wl ON wl.id = p."whitePlayerId" AND wl."isActive"
  LEFT JOIN legends bl ON bl.id = p."blackPlayerId" AND bl."isActive"`;

/** The practice set's candidates: active positions with an active legend on either side. */
export function practiceSql(): Prisma.Sql {
  return Prisma.sql`SELECT ${COLUMNS} ${FROM}
   WHERE p."isActive" AND (wl.id IS NOT NULL OR bl.id IS NOT NULL)
   ORDER BY p."createdAt", p.id
   LIMIT ${PRACTICE_SCAN}`;
}

/** One active position by slug (`chess_positions_referenceId_key`). */
export function positionBySlugSql(slug: string): Prisma.Sql {
  return Prisma.sql`SELECT ${COLUMNS} ${FROM} WHERE p."referenceId" = ${slug} AND p."isActive" LIMIT 1`;
}

// ── pure mapping ──────────────────────────────────────────────────────────────────────────────────────────────────

const text = (s: string | null | undefined, max: number): string | null => {
  const t = s?.trim();
  return t ? t.slice(0, max) : null;
};
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export function isLegalFen(fen: string): boolean {
  try {
    new Chess(fen);
    return true;
  } catch {
    return false;
  }
}

export function sideToMoveOf(row: Pick<LegendPositionRow, "sideToMove" | "fen">): Side {
  return sideOf(row.sideToMove) ?? fenSide(row.fen);
}

/** The member's default side: the legend on the side to move (both players can be legends), else the legend's side. */
export function heroSideOf(row: Pick<LegendPositionRow, "sideToMove" | "fen" | "whitePlayerId" | "blackPlayerId">): Side {
  const toMove = sideToMoveOf(row);
  const legendOn = (s: Side) => (s === "w" ? row.whitePlayerId : row.blackPlayerId) != null;
  if (legendOn(toMove)) return toMove;
  if (legendOn("w")) return "w";
  if (legendOn("b")) return "b";
  return toMove;
}

/** Lower-case P8 theme keys from `positionContext.theme` / `.themes`. */
export function themesOf(row: Pick<LegendPositionRow, "positionContext">): string[] {
  const ctx = record(row.positionContext);
  const raw = [ctx.theme, ...(Array.isArray(ctx.themes) ? ctx.themes : [])];
  const out: string[] = [];
  for (const t of raw) {
    const key = typeof t === "string" ? t.trim().toLowerCase().replace(/[^a-z]/g, "") : "";
    if (THEME.test(key) && !out.includes(key)) out.push(key);
  }
  return out.slice(0, 8);
}

const yearOf = (row: Pick<LegendPositionRow, "eventDate">): number | null =>
  row.eventDate ? new Date(row.eventDate).getUTCFullYear() : null;

/** "Garry Kasparov vs Veselin Topalov, Wijk aan Zee 1999. White to move." (≤ 160). */
export function positionLabel(card: Pick<PositionCard, "white" | "black" | "event" | "year" | "sideToMove">): string {
  const where = [card.event, card.year != null ? String(card.year) : null].filter(Boolean).join(" ");
  const who = `${card.white} vs ${card.black}${where ? `, ${where}` : ""}`;
  return `${who}. ${card.sideToMove === "w" ? "White" : "Black"} to move.`.slice(0, 160);
}

export function toPositionCard(row: LegendPositionRow): PositionCard {
  const design = DESIGN_ORDER[fenKey(row.fen)];
  const white = text(row.whitePlayerName, 60) ?? "White";
  const black = text(row.blackPlayerName, 60) ?? "Black";
  const base = {
    slug: row.referenceId,
    white,
    black,
    event: text(row.tournamentName, 80),
    year: yearOf(row),
    fen: row.fen.trim(),
    sideToMove: sideToMoveOf(row),
    heroSide: heroSideOf(row),
    themes: themesOf(row),
    blurb: text(str(record(row.positionContext).description), 280),
    tc: design?.tc ?? DEFAULT_TC,
    availableFrom: null,
  };
  return { ...base, label: positionLabel(base) };
}

const legendRef = (ref: string | null, name: string | null, born: number | null, died: number | null): LegendRef | null =>
  ref && name ? { slug: ref, name, living: died == null && born != null && born > 1900 } : null;

/** P2's StartPosition view of the row (the shape `metaForPosition` reads). */
function startPositionOf(row: LegendPositionRow): StartPosition {
  return {
    id: BigInt(row.id),
    referenceId: row.referenceId,
    fen: row.fen,
    sideToMove: row.sideToMove,
    pgn: row.pgn,
    moveNumber: row.moveNumber,
    whitePlayerName: row.whitePlayerName,
    blackPlayerName: row.blackPlayerName,
    whitePlayerId: row.whitePlayerId != null ? BigInt(row.whitePlayerId) : null,
    blackPlayerId: row.blackPlayerId != null ? BigInt(row.blackPlayerId) : null,
    tournamentName: row.tournamentName,
    eventDate: row.eventDate ? new Date(row.eventDate) : null,
    positionType: row.positionType,
  };
}

export function toPositionDetail(row: LegendPositionRow): PositionDetail {
  const ctx = record(row.positionContext);
  const game = record(row.gameMetadata);
  const prefix = prefixFromPgn(row.pgn, row.fen);
  const eco = str(ctx.eco);
  return {
    ...toPositionCard(row),
    title: text(str(ctx.gameName) ?? str(game.title), 80),
    round: text(str(game.round), 24),
    ecoCode: eco && eco.length === 3 ? eco : null,
    openingName: text(str(ctx.openingName), 80),
    legendRefs: {
      white: legendRef(row.wlRef, row.wlName, row.wlBorn, row.wlDied),
      black: legendRef(row.blRef, row.blName, row.blBorn, row.blDied),
    },
    prefixSans: prefix.sans.join(" "),
    startPly: startPlyOf(row.fen),
    hasExplanation: row.hasExplanation,
  };
}

/** The legend's move from the position: the next move of the legend game's score, or null when it does not continue. */
export function legendMoveOf(pgn: string | null, fen: string): { uci: string; san: string } | null {
  if (!pgn?.trim()) return null;
  try {
    const loaded = new Chess();
    loaded.loadPgn(pgn);
    const history = loaded.history();
    const walk = new Chess(loaded.getHeaders().FEN ?? undefined);
    const target = fen.trim().split(/\s+/).slice(0, 2).join(" ");
    const here = () => walk.fen().split(" ").slice(0, 2).join(" ");
    for (let i = 0; i <= history.length; i++) {
      if (here() === target) {
        const next = history[i];
        if (!next) return null;
        const m = walk.move(next);
        return { uci: `${m.from}${m.to}${m.promotion ?? ""}`, san: m.san };
      }
      if (i < history.length) walk.move(history[i]!);
    }
  } catch {
    // A score chess.js cannot read: no legend move (never a wrong one).
  }
  return null;
}

/**
 * The server-only play DTO (P8's `getPositionForPlay`): the detail plus the legend's move (spoilers: never
 * serialised to a browser), the row id and the `GameMetaV1` a game from this position carries. `meta` is P2's
 * `metaForPosition(row, heroSide)`: header, prefix and position card equal what POST /api/games writes, and
 * `position.legendSide` is the hero side (P8's PLAY-1 rule).
 */
export type PositionForPlay = PositionDetail & {
  /** `chess_positions.id` as a decimal string (JSON-safe; `BigInt(positionId)` for a write). */
  positionId: string;
  legendMoveUci: string | null;
  legendMoveSan: string | null;
  legendMateMove: number | null;
  meta: GameMetaV1Input;
};

export function toPositionForPlay(row: LegendPositionRow): PositionForPlay {
  const detail = toPositionDetail(row);
  const move = legendMoveOf(row.pgn, row.fen);
  return {
    ...detail,
    positionId: row.id,
    legendMoveUci: move?.uci ?? null,
    legendMoveSan: move?.san ?? null,
    legendMateMove: null,
    meta: metaForPosition(startPositionOf(row), detail.heroSide),
  };
}

/** Practice set order: the design order first, then `createdAt`, then id (rows arrive in that secondary order). */
export function orderPractice(rows: readonly LegendPositionRow[]): LegendPositionRow[] {
  const rank = (r: LegendPositionRow) => DESIGN_ORDER[fenKey(r.fen)]?.order ?? Number.POSITIVE_INFINITY;
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
    .map(({ r }) => r);
}

// ── reads ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function readPracticePositions(db: GamesDb): Promise<PracticePositions> {
  const rows = await db.$queryRaw<LegendPositionRow[]>(practiceSql());
  const items = orderPractice(rows.filter((r) => isLegalFen(r.fen)))
    .slice(0, PRACTICE_LIMIT)
    .map(toPositionCard);
  return { items, nextCursor: null };
}

async function readRow(db: GamesDb, slug: string): Promise<LegendPositionRow | null> {
  if (!POSITION_SLUG.test(slug)) return null;
  const rows = await db.$queryRaw<LegendPositionRow[]>(positionBySlugSql(slug));
  const row = rows[0];
  return row && isLegalFen(row.fen) ? row : null;
}

/** The public detail of an active position, or null (unknown, inactive or an illegal FEN). */
export async function readPosition(db: GamesDb, slug: string): Promise<PositionDetail | null> {
  const row = await readRow(db, slug);
  return row ? toPositionDetail(row) : null;
}

/** The server-only play DTO, or null. */
export async function readPositionForPlay(db: GamesDb, slug: string): Promise<PositionForPlay | null> {
  const row = await readRow(db, slug);
  return row ? toPositionForPlay(row) : null;
}

/**
 * The whole practice set as play DTOs, in practice order, in one statement: for scripts that run outside Next (the
 * legend-pool builder, seeds), which cannot use the cached wrappers. Same rows and order as `readPracticePositions`.
 */
export async function readPracticeForPlay(db: GamesDb): Promise<PositionForPlay[]> {
  const rows = await db.$queryRaw<LegendPositionRow[]>(practiceSql());
  return orderPractice(rows.filter((r) => isLegalFen(r.fen)))
    .slice(0, PRACTICE_LIMIT)
    .map(toPositionForPlay);
}
