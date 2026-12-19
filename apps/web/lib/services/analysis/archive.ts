// My games (phase-03 plan §5.10, §7.2 G1, §7.3 listMyGames, §9.3; P3-D25, P3-D27). The `/games` RSC (through
// WEB/lib/data/games.ts) and `GET /api/me/games` call the same function, so the first paint and a client refetch of
// page 1 agree.
//
// - Keyset pages over `game_players."endedAt"`: the cursor is P1's opaque base64url `[1, endedAt ISO, gameId]`
//   (`@repo/contracts/http/cursor`); a tampered or foreign cursor is a 400 on `cursor`, never a scan from the start.
// - Page 1 (no cursor) and `limit=0` carry `filteredTotal` and `counts.all`; later pages carry only `nextCursor` (AP-38).
// - The strong ETag is `g<users.gamesVersion>-<hash(filter, cursor, limit, year)>`: every write that changes a row
//   (a finish, A3/A4, the worker's done and fail batches) bumps gamesVersion, so a revalidation needs no statement
//   beyond the viewer (P3-D27). The UTC year is in the hash because the date labels drop the year for this year.
// - P4 (phase-04 plan §4.11): `?source=` picks one source tab; the counts carry `replay`/`chesscom`/`lichess` once
//   the viewer has imported games (a Replay-only archive answers `{ all }`, so the tabs stay hidden for it).
// - P12 (phase-12 plan §4.8, §13 WP-F): `?tournament=<slug>` keeps one arena's games (the results page's
//   "Review My Games"); a malformed slug is ignored like any unknown filter value.
import { decodeCursor, encodeCursor } from "@repo/contracts/http/cursor";
import {
  gamesFilterOf,
  gamesFilterToSearch,
  type GameRowDTO,
  type GamesFilter,
  type GamesPageMeta,
  type GamesQuery,
} from "@repo/contracts/http/games";
import { GAME_SOURCES_WIRE, MAX_MOMENTS, type GameSourceWire } from "@repo/contracts/http/review";
import { openingOfGame } from "@repo/chess-import/opening-name";
import { isValidTimeZone } from "@repo/chess-training/tz";
import { ApiError } from "@/lib/api/api-error";
import { fnv1a64 } from "@/lib/api/etag";
import type { Viewer } from "@/lib/auth/viewer";
import { gameOpponentName } from "@/lib/games/legend-opponent";
import { isProvisional } from "@repo/game-core/rating/game";
import type { GamesDb } from "@/lib/games/snapshot.server";
import {
  archiveCountsSql,
  archivePageSql,
  type ArchiveCountsRow,
  type ArchiveCursor,
  type ArchiveFilter,
  type ArchiveRow,
} from "./archive-sql";
import { opponentKindOf, playedAtLabelOf, tcOf } from "./review-dto";

export type { ArchiveFilter };
export type ArchiveRequest = { filter: ArchiveFilter; cursor: ArchiveCursor | null; limit: number; sel?: string | null };

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const BIGINT_ID = /^[1-9]\d{0,18}$/;
const INT8_MAX = 9_223_372_036_854_775_807n;

/** Decodes a G1 cursor; null for none. A malformed one throws the 400 the route answers (path `cursor`). */
export function decodeArchiveCursor(raw: string | undefined | null): ArchiveCursor | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const parts = decodeCursor<[string, string]>(raw, 2);
  const bad = () => new ApiError("validation_failed", { fields: { cursor: "Invalid cursor" } });
  if (!parts) throw bad();
  const [endedAt, gameId] = parts;
  if (typeof endedAt !== "string" || !ISO_MS.test(endedAt) || Number.isNaN(Date.parse(endedAt))) throw bad();
  if (typeof gameId !== "string" || !BIGINT_ID.test(gameId) || BigInt(gameId) > INT8_MAX) throw bad();
  return { endedAt, gameId };
}

export function encodeArchiveCursor(row: Pick<ArchiveRow, "endedAt" | "gameId">): string {
  return encodeCursor([new Date(row.endedAt).toISOString(), row.gameId.toString()]);
}

/** The parsed G1 query (the RSC builds the same from its searchParams with `gamesFilterOf`). */
export function archiveRequestOf(query: GamesQuery & { tournament?: string }): ArchiveRequest {
  const filter = withSource(gamesFilterOf({ q: query.q, result: query.result, tc: query.tc, moments: query.moments }), query.source);
  return {
    filter: withTournament(withProfileFilters(filter, query.src, query.legend === true), query.tournament),
    cursor: decodeArchiveCursor(query.cursor),
    limit: query.limit,
    ...(query.sel ? { sel: query.sel } : {}),
  };
}

type SearchParams = Record<string, string | string[] | undefined>;

const firstOf = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
/** zod 4 `stringbool()`'s truthy strings (GamesQuery.moments), so the page and G1 agree on `?moments=`. */
const TRUTHY = new Set(["1", "true", "yes", "on", "y", "enabled"]);

/** The filter plus a known source tab (an unknown or absent one is All). */
function withSource(filter: GamesFilter, source: string | undefined): ArchiveFilter {
  return source && (GAME_SOURCES_WIRE as readonly string[]).includes(source) ? { ...filter, source: source as GameSourceWire } : filter;
}

/**
 * P10 (phase-10 §7.1 G1): the profile Games tab's source chips (`src=replay,chesscom`, unknown values dropped, every
 * source = no condition) and the legend checkbox. Absent → the filter unchanged (the P3 archive never sends them).
 */
export function withProfileFilters(filter: ArchiveFilter, src: string | undefined, legend: boolean): ArchiveFilter {
  const out: ArchiveFilter = { ...filter };
  const srcs = [...new Set((src ?? "").split(",").map((s) => s.trim()))].filter((s): s is GameSourceWire =>
    (GAME_SOURCES_WIRE as readonly string[]).includes(s),
  );
  if (srcs.length > 0 && srcs.length < GAME_SOURCES_WIRE.length) out.srcs = srcs.sort();
  if (legend) out.legend = true;
  return out;
}

/** The filter of a `/games?…` URL for the RSC (unknown values dropped, a 1-character search ignored): G1's parsing. */
export function parseGamesFilter(sp: SearchParams): ArchiveFilter {
  const moments = (firstOf(sp.moments) ?? "").trim().toLowerCase();
  const filter = gamesFilterOf({ q: firstOf(sp.q), result: firstOf(sp.result), tc: firstOf(sp.tc), moments: TRUTHY.has(moments) });
  const legend = TRUTHY.has((firstOf(sp.legend) ?? "").trim().toLowerCase());
  return withTournament(withProfileFilters(withSource(filter, firstOf(sp.source)), firstOf(sp.src), legend), firstOf(sp.tournament));
}

/** A tournament slug as the URLs carry it (kebab case, ≤ 80 characters: `tournaments.slug`). */
const TOURNAMENT_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** P12: `?tournament=<slug>` (trimmed, lower-cased); anything that is not a slug leaves the filter unchanged. */
export function withTournament(filter: ArchiveFilter, raw: string | undefined | null): ArchiveFilter {
  const slug = (raw ?? "").trim().toLowerCase();
  return slug.length > 0 && slug.length <= 80 && TOURNAMENT_SLUG.test(slug) ? { ...filter, tournament: slug } : filter;
}

/** `g<gamesVersion>-<fnv1a64>` (quoted by route()). The source tab joins the hash only when one is picked. */
export function archiveEtag(gamesVersion: number, req: ArchiveRequest, nowMs: number, timeZone = "UTC"): string {
  const cursor = req.cursor ? `${req.cursor.endedAt}|${req.cursor.gameId}` : "";
  const year = new Date(nowMs).getUTCFullYear();
  const source = req.filter.source ? `#source=${req.filter.source}` : "";
  // P10: the profile filters join the hash only when set (an unchanged P3 request keeps its tag).
  const profile = `${req.filter.srcs?.length ? `#src=${req.filter.srcs.join(",")}` : ""}${req.filter.legend ? "#legend" : ""}${req.filter.tournament ? `#t=${req.filter.tournament}` : ""}`;
  // The row dates are in the viewer's zone (D9): a zone change changes the labels.
  const zone = timeZone === "UTC" ? "" : `#tz=${timeZone}`;
  const sel = req.sel ? `#sel=${req.sel}` : "";
  return `g${gamesVersion}-${fnv1a64(`${gamesFilterToSearch(req.filter)}#${cursor}#${req.limit}#${year}${source}${profile}${zone}${sel}`)}`;
}

/** The zone the archive dates are printed in: the member's (Home's rule, `timeZoneOf`), else UTC. */
export function archiveTimeZone(viewer: { onboarding?: { timeZone?: string | null } | null; user?: { timeZone?: string | null } | null }): string {
  const tz = viewer.onboarding?.timeZone ?? viewer.user?.timeZone ?? "UTC";
  return isValidTimeZone(tz) ? tz : "UTC";
}

const STATUS_WIRE: Record<ArchiveRow["analysisStatus"], GameRowDTO["analysisStatus"]> = {
  NONE: "none",
  QUEUED: "queued",
  RUNNING: "running",
  DONE: "done",
  FAILED: "failed",
  SKIPPED: "skipped",
};
const RESULT_WIRE: Record<ArchiveRow["result"], GameRowDTO["result"]> = { WIN: "win", LOSS: "loss", DRAW: "draw" };
const SOURCE_WIRE: Record<ArchiveRow["source"], GameRowDTO["source"]> = {
  REPLAY: "replay",
  CHESSCOM: "chesscom",
  LICHESS: "lichess",
};

const roundOrNull = (v: number | null): number | null =>
  v === null || !Number.isFinite(v) ? null : Math.min(100, Math.max(0, Math.round(v)));

/**
 * fix-r6 (staging m8): a member opponent's "?" as it was when the game started (fewer than 5 rated games in the pool
 * then: their games now minus those rated since; no row = a seed with none). Nothing for bots, legends and imports.
 */
export function opponentProvisional(
  row: Pick<ArchiveRow, "opponentRating" | "oppPoolGames" | "oppRatedSinceStart">,
  kind: GameRowDTO["opponent"]["kind"],
): { provisional?: boolean } {
  if (kind !== "member" || row.opponentRating === null || row.oppRatedSinceStart === undefined || row.oppRatedSinceStart === null) return {};
  return { provisional: isProvisional(Math.max(0, (row.oppPoolGames ?? 0) - row.oppRatedSinceStart)) };
}

/** One archive row (GameRowDTO). Only the ref leaves the server. */
export function gameRowOf(row: ArchiveRow, nowMs: number, timeZone = "UTC"): GameRowDTO {
  const kind = opponentKindOf({ opponentUserId: row.opponentUserId, mode: row.mode, source: row.source, opponentIsLegend: false });
  // A legend game names the legend the engine played, not "Engine 2200" (fix-r5 F8).
  // fix-r9 item 4: the one naming rule (a plain bot game is "Engine <n>", never the bot account's "Chess Bot").
  const name = gameOpponentName({ ...row, opponentName: row.opponentName.trim() }).slice(0, 120) || (kind === "bot" ? "Engine" : "Opponent");
  const tc = tcOf({ timeClass: row.timeClass, initialTimeSeconds: row.initialTimeSeconds, incrementSeconds: row.incrementSeconds });
  // The shared rule (opening-name.ts): a stored proper name as it is, else the book's line for the moves, else the
  // provider's name without its move tail (names stored from a Chess.com slug before the fix).
  const named = row.openingName?.trim()
    ? openingOfGame({ name: row.openingName, eco: row.ecoCode, startingFen: row.startingFen ?? "", moves: row.openingMoves ?? "" })
    : null;
  const opening = named?.eco && /^[A-E]\d{2}$/.test(named.eco) ? { eco: named.eco, name: named.name.slice(0, 120) } : null;
  const endedAt = new Date(row.endedAt);
  return {
    ref: row.ref,
    color: row.color,
    result: RESULT_WIRE[row.result],
    opponent: { name, rating: row.opponentRating, kind, ...opponentProvisional(row, kind) },
    headline: row.headline ? row.headline.slice(0, 80) : null,
    opening,
    // FIX-6 (item 3, D-P6-FIX6-3): a game started from an opening preset ("Open Game") is named by its opening, the
    // name Home and the review show (`openingOfGame`); the title stays for a legend's position.
    positionTitle: row.positionTitle?.trim() && !(opening && row.positionIsOpening) ? row.positionTitle.trim().slice(0, 160) : null,
    tc: { label: tc.label.slice(0, 40), timeClass: tc.timeClass },
    playedAt: endedAt.toISOString(),
    playedAtLabel: playedAtLabelOf(endedAt, nowMs, timeZone),
    ratingDelta: row.ratingDelta,
    source: SOURCE_WIRE[row.source],
    finalFen: row.fen,
    analysisStatus: STATUS_WIRE[row.analysisStatus],
    momentsCount: Math.min(MAX_MOMENTS, Math.max(0, row.momentsCount)),
    accuracy: roundOrNull(row.accuracy),
    hasComparison: row.hasComparison,
  };
}

export type ArchivePage = { rows: GameRowDTO[]; meta: GamesPageMeta };

/**
 * `meta.counts`: `all`, plus the three source counts once any imported game exists (P4 source tabs). A Replay-only
 * archive keeps P3's `{ all }`: the client reads absent source counts as "everything is Replay Chess".
 */
export function countsOf(c: ArchiveCountsRow): NonNullable<GamesPageMeta["counts"]> {
  const all = Number(c.all);
  const chesscom = c.chesscom === undefined || c.chesscom === null ? 0 : Number(c.chesscom);
  const lichess = c.lichess === undefined || c.lichess === null ? 0 : Number(c.lichess);
  if (chesscom + lichess === 0) return { all };
  const replay = c.replay === undefined || c.replay === null ? Math.max(0, all - chesscom - lichess) : Number(c.replay);
  return { all, replay, chesscom, lichess };
}

/** Page 1 or a count-only request: the totals are part of the answer (AP-38). */
export function countsWanted(req: Pick<ArchiveRequest, "cursor" | "limit">): boolean {
  return req.cursor === null || req.limit === 0;
}

/**
 * G1 / the `/games` first paint: the viewer's own finished games, newest first. One page statement and, on page 1 or
 * with `limit=0`, the counts statement in parallel (only the counts for `limit=0`).
 */
export async function listMyGames(
  db: GamesDb,
  viewer: Pick<Viewer, "id"> & Parameters<typeof archiveTimeZone>[0],
  req: ArchiveRequest,
  nowMs: number,
): Promise<ArchivePage> {
  // fix-r13 item 1: a `sel` read with limit=0 is the selected game only (no counts).
  const withCounts = countsWanted(req) && !(req.sel && req.limit === 0);
  const [rows, counts, selected] = await Promise.all([
    req.limit > 0
      ? db.$queryRaw<ArchiveRow[]>(archivePageSql(viewer.id, req.filter, req.cursor, req.limit))
      : Promise.resolve([] as ArchiveRow[]),
    withCounts ? db.$queryRaw<ArchiveCountsRow[]>(archiveCountsSql(viewer.id, req.filter)) : Promise.resolve(null),
    req.sel ? readSelected(db, viewer.id, req.filter, req.sel) : Promise.resolve(undefined),
  ]);
  const page = rows.slice(0, req.limit);
  const nextCursor = req.limit > 0 && rows.length > req.limit ? encodeArchiveCursor(page[page.length - 1]!) : null;
  const meta: GamesPageMeta = { nextCursor };
  if (counts) {
    const c = counts[0] ?? { filteredTotal: 0, all: 0 };
    meta.filteredTotal = Number(c.filteredTotal);
    meta.counts = countsOf(c);
  }
  const tz = archiveTimeZone(viewer);
  if (selected !== undefined) meta.selected = selected ? { row: gameRowOf(selected.row, nowMs, tz), inFilter: selected.inFilter } : null;
  return { rows: page.map((r) => gameRowOf(r, nowMs, tz)), meta };
}

/**
 * fix-r13 item 1 (staging 6707e9a3: `/games?sel=<ref>` for the member's 45th or 268th game selected nothing and
 * previewed the newest): the selected game by ref, whatever page it is on, and whether the current filter shows it.
 * Scoped to the viewer's own finished games (game_players.userId), so another member's ref reads as null.
 */
async function readSelected(db: GamesDb, userId: bigint, filter: ArchiveFilter, ref: string): Promise<{ row: ArchiveRow; inFilter: boolean } | null> {
  const [inFilter, any] = await Promise.all([
    db.$queryRaw<ArchiveRow[]>(archivePageSql(userId, filter, null, 1, ref)),
    db.$queryRaw<ArchiveRow[]>(archivePageSql(userId, null, null, 1, ref)),
  ]);
  const row = inFilter[0] ?? any[0];
  return row ? { row, inFilter: inFilter.length > 0 } : null;
}
