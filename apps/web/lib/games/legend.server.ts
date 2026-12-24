// Legend practice games (phase-08 plan §7.3 PLAY-1 / PLAY-4 legend extensions, §8.5 rules, D8-8, D8-9; IC §0.13–0.17).
//
// A `LEGEND_BOT` game is a P2 bot game played from a verified practice position, with the legend's real move as the
// hidden target. P2's files call in here through one hook each:
//   - create-bot-game.server.ts: `createLegendGame()` when the body says `LEGEND_BOT` and `learn-v3` is on
//     (`legendPracticeOn()`); with the flag off P2's `400 validation_failed {reason: "mode_not_available"}` stays;
//   - snapshot.server.ts: `legendSnapshotPatch()` adds `GameSnapshot.legend` (the wire mode stays "BOT", IC §0.13)
//     and the D8-8 study phase of a fresh first game of a series;
//   - complete-bot-game.server.ts: `legendCompleteOf()` appends `CompleteResponse.legend` (the reveal) once the server
//     has accepted the end of the game.
//
// Create = one batch transaction (Q-G1/Q-G2, ≤ 5 statements): the game + its game_players row (P2's createLiveGame
// CTE), the position's play counter, `seriesNo` for a rematch/restart, and a Restart's abort of an IN_PROGRESS parent
// (whatever its ply count, D8-8). Reads before it: the cached play DTO (`getPositionForPlay`, server-only, the only
// reader of the spoiler columns), the parent row or the reuse probe, the rating profile.
//
// SPOILER RULE (§11): `legendMoveUci/San` and `legendMateMove` are read here only to compute the reveal after the game
// ended; nothing returned before that carries them (the snapshot block is built from the public positions volume).
//
// The server-only data modules are imported lazily, so P2's plain Node unit tests can import the files that hook in
// here without the `server-only` stub.
import type { CompleteResponse, GameCreateBody, LegendBlock, LegendCompleteExtra, LegendEntry } from "@repo/contracts/http/games";
import { legendCreateProblems } from "@repo/contracts/http/games";
import type { PositionLegendRef } from "@repo/contracts/http/catalog";
import { Prisma } from "@repo/db";
import { createLiveGameSql, timeClassOf } from "@repo/db/games";
import type { GameMetaV1Input } from "@repo/db/json";
import { MAX_BOT_ELO, MIN_BOT_ELO, defaultBotElo } from "@repo/game-core/bot/strength";
import { foundLegendMove, teaserKey } from "@repo/game-core/legend/found-move";
import { Chess } from "chess.js";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { captureGameServerEvent } from "@/lib/analytics/server-events";
import { getFlags, type FlagViewer } from "@/lib/flags";
import { BAND_MIDPOINT } from "@/lib/onboarding/suggest-band";
import type { GameSnapshot } from "@repo/game-core/snapshot";
import type { GameServerEventName, LearnServerEventName, EventProps } from "@repo/analytics";
import type { PositionForPlay } from "@/lib/data/catalog/positions-play";
import type { PositionVolumeRow } from "@/lib/catalog/positions";
import type { RatingBandDb } from "@repo/contracts/http/p04-plain";
import { BOT_GAME_EXPIRY_MS, BOT_USER_CODE, assertLegalFen, type CreateBotGameDb, type CreateBotGameResult } from "./create-bot-game.server";
import { loadGameSnapshot, rawDb, readGameRow, type GameRow, type GamesDb } from "./snapshot.server";
import { type Side } from "./start.server";
import { displayedRatingFor, type PoolRatings } from "./displayed-rating";

// ── rules (pure) ─────────────────────────────────────────────────────────────────────────────────────────────────

/** D8-8: the study phase of the first game of a series. */
export const LEGEND_STUDY_SECONDS = 30;
/** D8-9: the design's figure when no source gives a level. */
export const LEGEND_DEFAULT_BOT_ELO = 1400;
/** P2's `GameMetaV1.prefixSan` cap (P2:1027). */
export const LEGEND_PREFIX_MAX = 120;

export type LegendReason = "new" | "rematch" | "restart" | "next";

/** D8-8: 30 s on a new game entered from anywhere but "Next"; never on a rematch, restart or next. */
export function legendStudySeconds(reason: LegendReason, entry: LegendEntry): number {
  return reason === "new" && entry !== "next" ? LEGEND_STUDY_SECONDS : 0;
}

/** P2's ladder: 400–2200 in steps of 100 (1184 → 1200, 2600 → 2200); no value → 1400 (D8-9). */
export function snapBotElo(elo: number | null | undefined): number {
  if (elo == null || !Number.isFinite(elo)) return LEGEND_DEFAULT_BOT_ELO;
  return Math.min(MAX_BOT_ELO, Math.max(MIN_BOT_ELO, Math.round(elo / 100) * 100));
}

export type BotEloSources = {
  /** P9's `UserSettings.prefs.play.botStrength` (not in this base: always undefined until P9 merges). */
  prefs?: number | null;
  /** The displayed (Chess.com) rating for the time class, as P2's `createBotGame` reads it. */
  displayedRating?: number | null;
  /** P4 onboarding. */
  initialRating?: number | null;
  ratingBand?: RatingBandDb | null;
};

export type BotEloSource = "prefs" | "p2_default" | "p4_initial" | "p4_band" | "fallback";

/** D8-9 (IC §0.15): the first source that exists wins, snapped to the ladder. */
export function legendBotElo(s: BotEloSources): { elo: number; source: BotEloSource } {
  if (s.prefs != null && Number.isFinite(s.prefs)) return { elo: snapBotElo(s.prefs), source: "prefs" };
  if (s.displayedRating != null && Number.isFinite(s.displayedRating)) return { elo: snapBotElo(defaultBotElo(s.displayedRating)), source: "p2_default" };
  if (s.initialRating != null && Number.isFinite(s.initialRating)) return { elo: snapBotElo(s.initialRating), source: "p4_initial" };
  if (s.ratingBand) return { elo: snapBotElo(BAND_MIDPOINT[s.ratingBand]), source: "p4_band" };
  return { elo: LEGEND_DEFAULT_BOT_ELO, source: "fallback" };
}

/** The member's colour: hero side by default; rematch swaps the parent's, restart keeps it (§7.3 step 3–4). */
export function legendColor(
  reason: LegendReason,
  heroSide: Side,
  requested: GameCreateBody["color"],
  parentSide: Side | null,
  random: () => number = Math.random,
): Side {
  if (parentSide && reason === "rematch") return parentSide === "w" ? "b" : "w";
  if (parentSide && reason === "restart") return parentSide;
  if (requested === "w" || requested === "b") return requested;
  if (requested === "random") return random() < 0.5 ? "w" : "b";
  return heroSide;
}

/** §8.5 Series: parent + 1 for a rematch or restart, 1 for new and next. */
export function legendSeriesNo(reason: LegendReason, parentSeriesNo: number | null): number {
  return (reason === "rematch" || reason === "restart") && parentSeriesNo != null ? parentSeriesNo + 1 : 1;
}

const PLACEHOLDER = /^(various|unknown|nn|\?|-)$/i;

function tokens(name: string): string[] {
  return name.trim().split(/\s+/).filter(Boolean);
}

/**
 * The short display name of one side: the legend's surname ("Kasparov"); a player without a legend row by surname when
 * the name is a plain "First Last" ("Byrne"), else the whole name clipped ("Duke Karl of Brunswick and Count Isouard").
 */
export function sideShortName(playerName: string, legend: Pick<PositionLegendRef, "name"> | null, max = 40): string {
  const source = legend?.name?.trim() || playerName.trim();
  const t = tokens(source);
  if (t.length === 0 || PLACEHOLDER.test(source)) return (playerName.trim() || "?").slice(0, max);
  if (legend || t.length <= 2) return t[t.length - 1]!.slice(0, max);
  return source.slice(0, max);
}

/** "Kasparov vs Topalov · Wijk aan Zee 1999" (the panel header, `meta.header`, ≤ 80). */
export function legendHeader(p: { white: string; black: string; whiteLegend: PositionLegendRef | null; blackLegend: PositionLegendRef | null; event: string | null; year: number | null; title?: string | null }): string {
  const who = p.title?.trim() || `${sideShortName(p.white, p.whiteLegend)} vs ${sideShortName(p.black, p.blackLegend)}`;
  const event = p.event?.trim() ?? "";
  const when = p.year && !event.includes(String(p.year)) ? `${event ? `${event} ` : ""}${p.year}` : event;
  return (when ? `${who} · ${when}` : who).slice(0, 80);
}

/** "Kasparov vs Topalov" (titles of Next, the phone top bar). */
export function legendTitle(p: { white: string; black: string; whiteLegend: PositionLegendRef | null; blackLegend: PositionLegendRef | null }): string {
  return `${sideShortName(p.white, p.whiteLegend)} vs ${sideShortName(p.black, p.blackLegend)}`.slice(0, 80);
}

/**
 * The prefix the snapshot shows before "Game starts here": the last ≤ 120 SAN of `prefixSans`, with the full-move
 * number of the first kept SAN (P2:1027; a longer prefix keeps its tail and the move list shows a leading "…").
 */
export function legendPrefix(prefixSans: string, startPly: number): { sans: string[]; startMoveNo: number } {
  const all = prefixSans.split(/\s+/).filter(Boolean);
  if (all.length === 0 || all.length !== startPly) return { sans: [], startMoveNo: 1 };
  const sans = all.slice(-LEGEND_PREFIX_MAX);
  if (sans.some((s) => s.length > 8)) return { sans: [], startMoveNo: 1 };
  const firstPly = startPly - sans.length; // 0-based ply index of the first kept SAN
  return { sans, startMoveNo: Math.floor(firstPly / 2) + 1 };
}

/** `GameMetaV1` of a legend practice game (computed once at creation, §7.3 step 5). */
export function legendMeta(
  p: Pick<PositionForPlay, "white" | "black" | "whiteLegend" | "blackLegend" | "event" | "year" | "prefixSans" | "startPly" | "heroSide" | "title">,
  entry: LegendEntry,
): GameMetaV1Input {
  const refOf = (l: PositionForPlay["whiteLegend"]): PositionLegendRef | null => (l && l.slug ? { slug: l.slug, name: l.name, living: l.living } : null);
  const names = { white: p.white, black: p.black, whiteLegend: refOf(p.whiteLegend), blackLegend: refOf(p.blackLegend) };
  const prefix = legendPrefix(p.prefixSans, p.startPly);
  const last = prefix.sans.length > 0 ? prefix.sans[prefix.sans.length - 1]! : null;
  const lastMoveNo = Math.floor((p.startPly - 1) / 2) + 1;
  const afterLabel = last ? `after ${lastMoveNo}${p.startPly % 2 === 1 ? "." : "…"}${last}` : null;
  return {
    v: 1,
    header: legendHeader({ ...names, event: p.event, year: p.year, title: p.title }),
    prefixSan: prefix.sans,
    prefixStartMoveNo: prefix.startMoveNo,
    position: {
      name: (p.title?.trim() || legendTitle(names)).slice(0, 80),
      event: p.event ? p.event.slice(0, 80) : null,
      year: p.year,
      afterLabel: afterLabel && afterLabel.length <= 16 ? afterLabel : null,
      legendSide: p.heroSide,
    },
    entry,
  };
}

/** "24.Rxd4" / "9…b5" for the SAN played at 0-based absolute ply `ply`. */
export function numberedSan(ply: number, san: string): string {
  return `${Math.floor(ply / 2) + 1}${ply % 2 === 0 ? "." : "…"}${san}`.slice(0, 16);
}

/** The SAN of `uci` in `fen`, or null when it is not legal there. */
export function sanOf(fen: string, uci: string): string | null {
  try {
    const chess = new Chess(fen);
    const m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci.length > 4 ? { promotion: uci[4]!.toLowerCase() } : {}) });
    return m?.san ?? null;
  } catch {
    return null;
  }
}

export type RevealInput = {
  position: Pick<PositionForPlay, "fen" | "heroSide" | "startPly" | "legendMoveUci" | "legendMoveSan" | "legendMateMove">;
  memberColor: Side;
  /** The game's moves (UCI) from the starting FEN. */
  moves: readonly string[];
  next: LegendCompleteExtra["next"];
};

/** PLAY-4's `legend` block (§7.3, §8.5): the reveal, computed after the server accepted the end of the game. */
export function legendReveal(i: RevealInput): LegendCompleteExtra {
  const sideToMoveAtStart: Side = i.position.fen.trim().split(/\s+/)[1] === "b" ? "b" : "w";
  const firstMemberMoveUci = (sideToMoveAtStart === i.memberColor ? i.moves[0] : i.moves[1]) ?? null;
  const input = {
    memberColor: i.memberColor,
    heroSide: i.position.heroSide,
    sideToMoveAtStart,
    legendMoveUci: i.position.legendMoveUci,
    firstMemberMoveUci,
  };
  const legendSan = i.position.legendMoveSan ?? (i.position.legendMoveUci ? sanOf(i.position.fen, i.position.legendMoveUci) : null);
  let userFirstSan: string | null = null;
  if (firstMemberMoveUci) {
    const fen = sideToMoveAtStart === i.memberColor ? i.position.fen : afterUci(i.position.fen, i.moves[0]!);
    const san = fen ? sanOf(fen, firstMemberMoveUci) : null;
    const ply = i.position.startPly + (sideToMoveAtStart === i.memberColor ? 0 : 1);
    userFirstSan = san ? numberedSan(ply, san) : null;
  }
  return {
    foundLegendMove: foundLegendMove(input),
    legendMoveSan: legendSan ? numberedSan(i.position.startPly, legendSan) : null,
    userFirstSan,
    legendMateMove: i.position.legendMateMove,
    teaserKey: teaserKey(input),
    next: i.next,
  };
}

function afterUci(fen: string, uci: string): string | null {
  try {
    const chess = new Chess(fen);
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci.length > 4 ? { promotion: uci[4]!.toLowerCase() } : {}) });
    return chess.fen();
  } catch {
    return null;
  }
}

/** Next position (§8.3): a legend entry cycles through that legend's own positions, everything else the practice set. */
export function legendNext(
  rows: readonly PositionVolumeRow[],
  slug: string,
  entry: LegendEntry,
  now: Date,
  helpers: { nextInSet: (rows: readonly PositionVolumeRow[], slug: string, now: Date) => PositionVolumeRow | null; legendPositions: (rows: readonly PositionVolumeRow[], legendSlug: string) => PositionVolumeRow[] },
): LegendBlock["next"] {
  const current = rows.find((r) => r.slug === slug);
  let next: PositionVolumeRow | null = null;
  if (entry === "legend" && current) {
    const hero = current.heroSide === "w" ? current.whiteLegend : current.blackLegend;
    if (hero) {
      const set = helpers.legendPositions(rows, hero.slug).filter((r) => r.availableFrom === null || Date.parse(r.availableFrom) <= now.getTime());
      const idx = set.findIndex((r) => r.slug === slug);
      next = set.length > 1 && idx >= 0 ? set[(idx + 1) % set.length]! : null;
    }
  } else {
    next = helpers.nextInSet(rows, slug, now);
  }
  if (!next || next.slug === slug) return null;
  return { slug: next.slug, title: (next.title?.trim() || legendTitle(next)).slice(0, 80) };
}

/** `GameSnapshot.legend` from a positions-volume row (no spoiler: the volume has none). */
export function legendBlockOf(
  row: PositionVolumeRow,
  seriesNo: number,
  entry: LegendEntry,
  next: LegendBlock["next"],
): LegendBlock {
  const heroLegend = row.heroSide === "w" ? row.whiteLegend : row.blackLegend;
  const hero = row.heroSide === "w" ? { name: row.white, legend: row.whiteLegend } : { name: row.black, legend: row.blackLegend };
  const opp = row.heroSide === "w" ? { name: row.black, legend: row.blackLegend } : { name: row.white, legend: row.whiteLegend };
  return {
    slug: row.slug,
    heroName: sideShortName(hero.name, hero.legend),
    opponentName: sideShortName(opp.name, opp.legend),
    heroSide: row.heroSide,
    heroLiving: heroLegend?.living ?? false,
    legend: heroLegend ? { slug: heroLegend.slug, short: sideShortName(heroLegend.name, heroLegend, 20) } : null,
    seriesNo: Math.max(1, seriesNo),
    entry,
    next,
  };
}

const ENTRY_SET: ReadonlySet<string> = new Set<LegendEntry>(["catalogue", "detail", "legend", "next", "home", "onboarding", "lesson", "playhub"]);

/** `meta.entry` of a stored game ("catalogue" for a row written without one). */
export function entryOfMeta(meta: unknown): LegendEntry {
  const e = meta && typeof meta === "object" ? (meta as { entry?: unknown }).entry : undefined;
  return typeof e === "string" && ENTRY_SET.has(e) ? (e as LegendEntry) : "catalogue";
}

/**
 * D8-8 study window of a stored game: a fresh game (no move yet) created with `studySeconds > 0` studies until
 * `createdAt + studySeconds`; afterwards (or once a move was made) it plays.
 */
export function studyWindow(row: Pick<GameRow, "status" | "studySeconds" | "plyCount" | "moves" | "createdAt" | "startedAt">, nowMs: number): { endsAt: number } | null {
  if (row.status !== "IN_PROGRESS" || !(row.studySeconds > 0)) return null;
  if (row.plyCount > 0 || (row.moves ?? "").trim() !== "") return null;
  const start = new Date(row.startedAt ?? row.createdAt).getTime();
  const endsAt = start + row.studySeconds * 1000;
  return nowMs < endsAt ? { endsAt } : null;
}

// ── flag ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type LegendFlagSource = (viewer: unknown) => Promise<boolean>;
let flagSource: LegendFlagSource | null = null;

/** Test seam for the `learn-v3` decision; returns a restore function. */
export function setLegendFlagSource(next: LegendFlagSource | null): () => void {
  const previous = flagSource;
  flagSource = next;
  return () => {
    flagSource = previous;
  };
}

function isFlagViewer(v: unknown): v is FlagViewer {
  const o = v as { user?: { ref?: unknown; role?: unknown }; entitlement?: { member?: unknown } } | null;
  return !!o && typeof o.user?.ref === "string" && typeof o.user?.role === "string" && typeof o.entitlement?.member === "boolean";
}

/** `learn-v3` for this viewer (IC §0.7). A viewer the flags cannot read (hand-built in a test) is off. */
export async function legendPracticeOn(viewer: unknown): Promise<boolean> {
  if (flagSource) return flagSource(viewer);
  if (!isFlagViewer(viewer)) return false;
  return (await getFlags(viewer))["learn-v3"] === true;
}

// ── reads ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Q-G1: the member's newest unfinished legend game on this position (S14 resume, PLAY-1 reuse), or null. */
export function resumableLegendGameSql(userId: bigint, positionId: bigint): Prisma.Sql {
  return Prisma.sql`
    SELECT g."referenceId" AS ref, g."plyCount"
      FROM game_players gp
      JOIN games g ON g.id = gp."gameId"
     WHERE gp."userId" = ${userId} AND gp."endedAt" IS NULL
       AND g.mode = 'LEGEND_BOT' AND g."chessPositionId" = ${positionId} AND g.status = 'IN_PROGRESS'
     ORDER BY g."createdAt" DESC
     LIMIT 1`;
}

export async function findResumableLegendGame(db: GamesDb, userId: bigint, positionId: bigint): Promise<{ ref: string; plyCount: number } | null> {
  const rows = await db.$queryRaw<{ ref: string; plyCount: number }[]>(resumableLegendGameSql(userId, positionId));
  return rows[0] ?? null;
}

/** Q-G2: Restart aborts an IN_PROGRESS parent whatever its ply count (D8-8), with `meta.restarted`; P2's abort shape. */
export function restartAbortSql(parentId: bigint, memberSide: Side, endedAt: Date): Prisma.Sql {
  const meta = JSON.stringify({ restarted: true, abortedBy: memberSide });
  return Prisma.sql`
    WITH g AS (
      UPDATE games SET status = 'ABORTED', phase = 'ENDED', "phaseEndsAt" = NULL, "clockRunning" = NULL,
             "endMethod" = 'ABORTED', outcome = 'NONE', result = NULL, "winnerId" = NULL,
             meta = COALESCE(meta, '{}'::jsonb) || ${meta}::jsonb,
             "completedAt" = ${endedAt}::timestamp(3), "updatedAt" = now(), "analysisStatus" = 'SKIPPED'
       WHERE id = ${parentId} AND status = 'IN_PROGRESS' AND mode = 'LEGEND_BOT'
      RETURNING id, "plyCount"
    ), gp AS (
      UPDATE game_players p SET result = 'ABORTED', "endedAt" = ${endedAt}::timestamp(3), "updatedAt" = now()
        FROM g WHERE p."gameId" = g.id
      RETURNING p."userId"
    ), uv AS (
      UPDATE users u SET "gamesVersion" = u."gamesVersion" + 1
        FROM gp WHERE u.id = gp."userId"
      RETURNING u.id
    )
    SELECT (SELECT count(*) FROM g)::int AS aborted, (SELECT max("plyCount") FROM g)::int AS plies`;
}

async function playDto(slug: string, now: Date): Promise<PositionForPlay | null> {
  const { getPositionForPlay } = await import("@/lib/data/catalog/positions-play");
  return getPositionForPlay(slug, { now });
}

async function volumeRows(): Promise<readonly PositionVolumeRow[]> {
  const { positionsVolume } = await import("@/lib/data/catalog/volumes");
  return (await positionsVolume()).data;
}

async function nextFor(slug: string, entry: LegendEntry, now: Date): Promise<LegendBlock["next"]> {
  const [rows, helpers] = await Promise.all([volumeRows(), import("@/lib/catalog/positions")]);
  return legendNext(rows, slug, entry, now, helpers);
}

// ── telemetry (after(), never thrown) ────────────────────────────────────────────────────────────────────────────

function capture<N extends LearnServerEventName>(event: N, props: EventProps<N>, distinctId: string): void {
  // The server capturer is P2's (posthog-node, flushed per event); the learn registry owns this event's props.
  getRouteDeps().after(() => captureGameServerEvent(event as unknown as GameServerEventName, props as never, distinctId));
}

// ── PLAY-1 ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type LegendViewer = {
  id: bigint;
  ref?: string;
  user: { name: string; ref?: string };
  onboarding?: { initialRating: number | null; ratingBand: RatingBandDb | null } | null;
};

export type LegendCreateResult = CreateBotGameResult & {
  /** The `bot_game_started` legend props (P2's event, §10.1) for the route. */
  legendEvent: { mode: "legend_bot"; slug: string; series_no: number; entry: LegendEntry; study_s: number };
};

type ParentLegendGame = { row: GameRow; side: Side };

async function readLegendParent(raw: GamesDb, ref: string, viewerId: bigint): Promise<ParentLegendGame> {
  const row = await readGameRow(raw, ref);
  const side: Side | null = !row ? null : row.whitePlayerId === viewerId ? "w" : row.blackPlayerId === viewerId ? "b" : null;
  if (!row || row.mode !== "LEGEND_BOT" || !side) throw new ApiError("not_found", { message: "That game does not exist." });
  return { row, side };
}

/** The slug a create body names: `legend_position` by slug, or a P2 `position` start by its ref (through the volume). */
async function slugOfStart(start: GameCreateBody["start"]): Promise<string | null> {
  if (start.kind === "legend_position") return start.slug;
  if (start.kind === "position") {
    const rows = await volumeRows();
    return rows.find((r) => r.ref === start.positionRef)?.slug ?? null;
  }
  return null;
}

/** `games.legend.create` span (phase-08 plan §10.2) around the work below. */
export async function createLegendGame(
  db: CreateBotGameDb,
  viewer: LegendViewer,
  body: GameCreateBody,
  now: Date,
  random: () => number = Math.random,
  poolRatings: PoolRatings = null,
): Promise<LegendCreateResult> {
  return getRouteDeps().telemetry.startSpan("games.legend.create", { reason: body.reason ?? "new" }, () => createLegendGameUnspanned(db, viewer, body, now, random, poolRatings));
}

/** PLAY-1 for `mode: "LEGEND_BOT"` (§7.3 steps 1–7). The caller (createBotGame) has checked `learn-v3`. */
async function createLegendGameUnspanned(
  db: CreateBotGameDb,
  viewer: LegendViewer,
  body: GameCreateBody,
  now: Date,
  random: () => number = Math.random,
  poolRatings: PoolRatings = null,
): Promise<LegendCreateResult> {
  const problems = legendCreateProblems(body);
  if (problems.length > 0) {
    throw new ApiError("validation_failed", {
      message: problems[0]!,
      fields: Object.fromEntries(problems.map((p) => [p.split(":")[0]!, p.split(": ").slice(1).join(": ") || p])),
    });
  }
  const raw = rawDb(db);
  const reason = body.reason as LegendReason;
  const parent = body.parentGameRef ? await readLegendParent(raw, body.parentGameRef, viewer.id) : null;
  const slug = parent ? parent.row.positionSlug ?? null : await slugOfStart(body.start);
  if (!slug) throw new ApiError("not_found", { message: "That position isn't available any more." });

  // 1. The play DTO (cached; 404 when missing, inactive, unverified or not yet available at ctx.now).
  const position = await playDto(slug, now);
  if (!position) throw new ApiError("not_found", { message: "That position isn't available any more." });
  assertLegalFen(position.fen);
  const positionId = BigInt(position.id);

  // 2. Reuse this member's open game on this position, whatever its ply count (reasons "new" and "next"; native N7: the
  //    web's S14 looks for one before it posts, an app does not). Rematch and Restart always make a new game.
  if (reason === "new" || reason === "next") {
    const open = await findResumableLegendGame(raw, viewer.id, positionId);
    if (open) {
      const read = await loadGameSnapshot(raw, open.ref, viewer.id, now.getTime());
      if (read) {
        const color = read.role.role === "player" && read.role.color ? read.role.color : position.heroSide;
        const entry = entryOfMeta(read.row.meta);
        return {
          snapshot: read.snapshot,
          ref: open.ref,
          botElo: read.row.botElo ?? LEGEND_DEFAULT_BOT_ELO,
          color,
          legendEvent: { mode: "legend_bot", slug, series_no: read.row.seriesNo ?? 1, entry, study_s: read.row.studySeconds },
        };
      }
    }
  }

  // 3–4. Series, colour, entry, level, time control.
  const entry: LegendEntry = parent ? (body.entry ?? entryOfMeta(parent.row.meta)) : (body.entry ?? (reason === "next" ? "next" : "catalogue"));
  const seriesNo = legendSeriesNo(reason, parent?.row.seriesNo ?? null);
  const color = legendColor(reason, position.heroSide, body.color, parent?.side ?? null, random);
  const parentTc = parent
    ? parent.row.timeClass === "UNTIMED"
      ? null
      : { initialSeconds: parent.row.initialTimeSeconds, incrementSeconds: parent.row.incrementSeconds }
    : undefined;
  const tc = parentTc === undefined ? position.tc : parentTc;
  const timeClass = timeClassOf(tc);
  // The profile feeds the bot strength default and, with play-hub-v3 off, the displayed rating (fix-b m15).
  const needProfile = (body.botElo === undefined && parent?.row.botElo == null) || !poolRatings;
  const [profile, bot] = await Promise.all([
    needProfile
      ? db.chessComProfile.findUnique({ where: { userId: viewer.id }, select: { bulletRating: true, blitzRating: true, rapidRating: true } })
      : Promise.resolve(null),
    db.user.findUnique({ where: { code: BOT_USER_CODE }, select: { id: true } }),
  ]);
  const botElo =
    body.botElo ??
    parent?.row.botElo ??
    legendBotElo({
      displayedRating: displayedRatingFor(poolRatings, profile, timeClass),
      initialRating: viewer.onboarding?.initialRating ?? null,
      ratingBand: viewer.onboarding?.ratingBand ?? null,
    }).elo;
  const studySeconds = legendStudySeconds(reason, entry);
  const meta = legendMeta(position, entry);
  const me = { userId: viewer.id, name: viewer.user.name, rating: displayedRatingFor(poolRatings, profile, timeClass) };

  // 5. Insert (+ counter, series, restart abort) in one batch transaction.
  const { sql, ref } = createLiveGameSql({
    mode: "LEGEND_BOT",
    creatorId: viewer.id,
    opponentId: bot?.id ?? null,
    white: color === "w" ? me : null,
    black: color === "b" ? me : null,
    bot: { elo: botElo, userId: bot?.id ?? null },
    startingFen: position.fen,
    initialTimeSeconds: tc?.initialSeconds ?? 0,
    incrementSeconds: tc?.incrementSeconds ?? 0,
    untimed: tc === null,
    status: "IN_PROGRESS",
    phase: "PLAYING",
    studySeconds,
    rated: false,
    chessPositionId: positionId,
    openingId: null,
    rematchOfId: parent ? parent.row.id : null,
    meta,
    expiresAt: new Date(now.getTime() + BOT_GAME_EXPIRY_MS),
    now,
  });
  const ops: Prisma.PrismaPromise<unknown>[] = [
    db.$queryRawUnsafe(sql.text, ...sql.values),
    db.chessPosition.update({ where: { id: positionId }, data: { timesPlayed: { increment: 1 } } }),
  ];
  if (seriesNo !== 1) {
    const series = Prisma.sql`UPDATE games SET "seriesNo" = ${seriesNo}::smallint WHERE "referenceId" = ${ref}`;
    ops.push(db.$executeRawUnsafe(series.text, ...series.values));
  }
  let abortIndex = -1;
  if (parent && reason === "restart" && parent.row.status === "IN_PROGRESS") {
    const abort = restartAbortSql(parent.row.id, parent.side, now);
    abortIndex = ops.length;
    ops.push(db.$queryRawUnsafe(abort.text, ...abort.values));
  }
  const results = await db.$transaction(ops);

  const read = await loadGameSnapshot(raw, ref, viewer.id, now.getTime());
  if (!read) throw new Error(`createLegendGame: ${ref} was not readable after insert`);

  // 7. Telemetry after the response (the route sends P2's bot_game_started with `legendEvent`).
  const distinctId = viewer.ref ?? viewer.user.ref;
  if (distinctId) {
    capture(
      "legend_practice_started",
      {
        slug,
        color: color === position.heroSide ? "hero" : "opposite",
        bot_elo: botElo,
        tc_initial_s: tc?.initialSeconds ?? 0,
        tc_increment_s: tc?.incrementSeconds ?? 0,
        series_no: seriesNo,
        reason,
        entry,
        study_s: studySeconds,
      },
      distinctId,
    );
    if (abortIndex >= 0) {
      const row = (results[abortIndex] as { aborted: number; plies: number | null }[] | undefined)?.[0];
      if (row && row.aborted === 1) capture("legend_practice_aborted", { slug, reason: "restart", plies: Math.max(0, row.plies ?? 0) }, distinctId);
    }
  }
  return {
    snapshot: read.snapshot,
    ref,
    botElo,
    color,
    legendEvent: { mode: "legend_bot", slug, series_no: seriesNo, entry, study_s: studySeconds },
  };
}

// ── snapshot (GET /api/games/[ref], the RSC, the create re-read) ─────────────────────────────────────────────────

/**
 * The legend additions to a `LEGEND_BOT` snapshot: `legend` (from the public positions volume; none when the position
 * left the catalogue) and, for a fresh first game of a series, the D8-8 study phase (the local runner runs it).
 */
export async function legendSnapshotPatch(row: GameRow, snapshot: GameSnapshot, nowMs: number): Promise<GameSnapshot & { legend?: LegendBlock }> {
  const out: GameSnapshot & { legend?: LegendBlock } = { ...snapshot };
  const study = snapshot.you.role === "player" ? studyWindow(row, nowMs) : null;
  if (study && snapshot.phase === "playing") {
    out.phase = "study";
    out.study = { endsAt: study.endsAt, ready: { w: false, b: false } };
  }
  const slug = row.positionSlug ?? null;
  if (!slug) return out;
  try {
    const rows = await volumeRows();
    const pos = rows.find((r) => r.slug === slug);
    if (!pos) return out;
    const entry = entryOfMeta(row.meta);
    const helpers = await import("@/lib/catalog/positions");
    out.legend = legendBlockOf(pos, row.seriesNo ?? 1, entry, legendNext(rows, slug, entry, new Date(nowMs), helpers));
    // fix-r14b item 10 (staging ba5b27d0: after a reload of an ended legend game resigned before the first move, the
    // card lost "You didn't play a move. Morphy played 10.Nxb5 here."): a finished game carries its reveal (the spoiler
    // rule only holds while it is played), computed exactly as PLAY-4 does.
    const me = snapshot.you.role === "player" ? snapshot.you.color : undefined;
    if (snapshot.result && me) {
      const { loadPositionForPlay } = await import("@/lib/data/catalog/positions-play");
      const position = await loadPositionForPlay(slug);
      const moves = snapshot.moves.trim() ? snapshot.moves.trim().split(/\s+/) : [];
      if (position) out.legend.reveal = legendReveal({ position, memberColor: me, moves, next: out.legend.next });
    }
  } catch (err) {
    getRouteDeps().log("warn", "legend.snapshot_block_failed", { ref: row.referenceId, error: err instanceof Error ? err.name : "unknown" });
  }
  return out;
}

// ── PLAY-4 ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type LegendCompleteInput = {
  row: GameRow;
  memberSide: Side;
  memberRef: string | null;
  moves: readonly string[];
  now: Date;
  /** Set only when this call finished the game (the event is sent once). */
  fresh?: { result: "win" | "loss" | "draw" | "aborted"; method: string; plies: number; hints: number; undos: number };
};

/** `CompleteResponse.legend` for a finished `LEGEND_BOT` game (null when the position left the catalogue). */
export async function legendCompleteOf(i: LegendCompleteInput): Promise<LegendCompleteExtra | null> {
  const slug = i.row.positionSlug ?? null;
  if (!slug || i.row.mode !== "LEGEND_BOT") return null;
  const { loadPositionForPlay } = await import("@/lib/data/catalog/positions-play");
  const position = await loadPositionForPlay(slug);
  if (!position) return null;
  const entry = entryOfMeta(i.row.meta);
  let next: LegendCompleteExtra["next"] = null;
  try {
    next = await nextFor(slug, entry, i.now);
  } catch {
    next = null;
  }
  const extra = legendReveal({ position, memberColor: i.memberSide, moves: i.moves, next });
  const f = i.fresh;
  if (f && f.result !== "aborted" && i.memberRef) {
    const started = new Date(i.row.startedAt ?? i.row.createdAt).getTime();
    capture(
      "legend_practice_completed",
      {
        slug,
        outcome: f.result,
        method: f.method,
        plies: f.plies,
        found_legend_move: extra.foundLegendMove,
        assist_hints_count: f.hints,
        assist_undos_count: f.undos,
        duration_s: Math.max(0, Math.round((i.now.getTime() - started) / 1000)),
        series_no: i.row.seriesNo ?? 1,
      },
      i.memberRef,
    );
  }
  return extra;
}

/** Appends `legend` to a complete response of a `LEGEND_BOT` game; any other game, or a failure, leaves it as is. */
export async function withLegendComplete(response: CompleteResponse, i: LegendCompleteInput): Promise<CompleteResponse> {
  if (i.row.mode !== "LEGEND_BOT" || response.status !== "COMPLETED") return response;
  try {
    const legend = await legendCompleteOf(i);
    return legend ? { ...response, legend } : response;
  } catch (err) {
    getRouteDeps().log("warn", "legend.complete_block_failed", { ref: i.row.referenceId, error: err instanceof Error ? err.name : "unknown" });
    return response;
  }
}
