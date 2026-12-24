// HTTP contracts of the games area (phase-02 plan §7, §7.1.1–§7.1.5; phase-03 plan §7.1 G1 and the widened
// `complete` response). Registry entries: registry/games.ts.
// The snapshot is the socket protocol's GameState plus the HTTP-only fields, so the RSC, `GET /api/games/[ref]` and
// the socket join ack carry one shape.
import { z } from "zod";
import { RatingPair } from "../socket/events";
import { EndMethod, GameState, TimeClassWire } from "../socket/game";
import { Color, CursorParam, FenLoose, IsoDateTime, Ref, Slug, Uci } from "./common";
import { GAMES_PAGE_LIMIT, GAMES_SEARCH_MAX, GAME_RESULT_FILTERS, GAME_TC_FILTERS } from "./plain";
import { AnalysisStatusWire, GameSourceWire, LegendSummaryDTO, Opening, PlayerKind } from "./review";
import { ShareCode } from "./share";

// The zod-free /games filter (plain.ts; the client imports it from there).
export {
  GAMES_PAGE_LIMIT,
  GAMES_SEARCH_MAX,
  GAMES_SEARCH_MIN,
  GAME_RESULT_FILTERS,
  GAME_TC_FILTERS,
  gamesFilterOf,
  gamesFilterToSearch,
  type GamesFilter,
} from "./plain";

export { EndMethod, GameState, Ref, Uci };

export const Side = Color;
export type Side = z.infer<typeof Side>;

/** Longest move list a bot game may checkpoint or complete. */
export const BOT_GAME_MAX_MOVES = 400;
/** A checkpoint `rev` more than this far ahead of the stored one is refused with 409 `rev_gap`. */
export const CHECKPOINT_REV_MAX_GAP = 64;

export const TimeControl = z
  .object({
    /** 15 s (fixtures) … 3 h. */
    initialSeconds: z.number().int().min(15).max(10_800),
    incrementSeconds: z.number().int().min(0).max(180),
  })
  .nullable();
export type TimeControl = z.infer<typeof TimeControl>;

/** Where a bot game starts. `random_position` is the legacy default of create-ai-game. */
export const GameStart = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("initial") }),
  z.object({ kind: z.literal("random_position") }),
  /** A random featured position of that legend. */
  z.object({ kind: z.literal("legend"), legendRef: Ref }),
  /** ChessPosition.referenceId. */
  z.object({ kind: z.literal("position"), positionRef: Ref }),
  z.object({ kind: z.literal("opening"), openingRef: Ref }),
  /** P8 (phase-08 §7.3 PLAY-1): a legend practice position by slug (`LEGEND_BOT` only). */
  z.object({ kind: z.literal("legend_position"), slug: Slug }),
  /** P9 (phase-09 plan §4.7, §7.1): a live shared position `/s/<code>` (P3's lower-case share code), resolved on the server. */
  z.object({ kind: z.literal("shared"), code: ShareCode }),
]);
export type GameStart = z.infer<typeof GameStart>;

/**
 * P8: where a legend practice game was started from (stored in `games.meta.entry`; `LEGEND_BOT` only). `next` and the
 * rematch/restart reasons get no study phase (D8-8).
 */
export const LEGEND_ENTRIES = ["catalogue", "detail", "legend", "next", "home", "onboarding", "lesson", "playhub"] as const;
export const LegendEntry = z.enum(LEGEND_ENTRIES);
export type LegendEntry = z.infer<typeof LegendEntry>;

export const GameRefParams = z.object({ ref: Ref });
export type GameRefParams = z.infer<typeof GameRefParams>;

// ── POST /api/games (§7.1.1) ────────────────────────────────────────────────────────────────────────────────────
export const GameCreateBody = z.object({
  /** LEGEND_BOT → 400 validation_failed {details.reason: "mode_not_available"} until P8's flag. */
  mode: z.enum(["BOT", "LEGEND_BOT"]),
  start: GameStart.default({ kind: "random_position" }),
  /** auto = legacy rule: the opening's side / the legend's side / the side to move. */
  color: z.enum(["w", "b", "random", "auto"]).default("auto"),
  /** Default from the viewer's rating (§8.13). */
  botElo: z.number().int().min(400).max(2200).multipleOf(100).optional(),
  tc: TimeControl.default({ initialSeconds: 600, incrementSeconds: 0 }),
  parentGameRef: Ref.optional(),
  /**
   * rematch: colours swapped vs the parent; restart: same colour, parent aborted if < 2 plies (`LEGEND_BOT`: whatever
   * the ply count, D8-8). P8 adds `next` (the next practice position; `LEGEND_BOT` only).
   */
  reason: z.enum(["new", "rematch", "restart", "next"]).default("new"),
  /** P8: `LEGEND_BOT` only; stored in `meta.entry`. */
  entry: LegendEntry.optional(),
});
export type GameCreateBody = z.infer<typeof GameCreateBody>;
export type GameCreateInput = z.input<typeof GameCreateBody>;

/**
 * The legend rules of a parsed create body (phase-08 §7.3 refine), checked by the server once `learn-v3` is on. They
 * are not a schema refinement, so a `LEGEND_BOT` body with the flag off still reaches P2's
 * `400 validation_failed {details.reason: "mode_not_available"}` unchanged (IC §0.7). Returns the problems (empty =
 * valid): `mode === "LEGEND_BOT"` ⇒ `start.kind ∈ {legend_position, position}`; `reason ∈ {rematch, restart}` ⇔
 * `parentGameRef`; `entry` and `reason: "next"` only for `LEGEND_BOT`.
 */
export function legendCreateProblems(body: Pick<GameCreateBody, "mode" | "start" | "reason" | "parentGameRef" | "entry">): string[] {
  const problems: string[] = [];
  const legend = body.mode === "LEGEND_BOT";
  if (legend && body.start.kind !== "legend_position" && body.start.kind !== "position") {
    problems.push("start: a LEGEND_BOT game starts from a legend_position or a position");
  }
  if (!legend && body.start.kind === "legend_position") problems.push("start: legend_position is for LEGEND_BOT games");
  const needsParent = body.reason === "rematch" || body.reason === "restart";
  if (needsParent && !body.parentGameRef) problems.push("parentGameRef: required for a rematch or a restart");
  if (!needsParent && body.parentGameRef) problems.push("parentGameRef: only for a rematch or a restart");
  if (!legend && body.entry !== undefined) problems.push("entry: only for LEGEND_BOT games");
  if (!legend && body.reason === "next") problems.push("reason: next is for LEGEND_BOT games");
  return problems;
}

// ── GET /api/games/[ref] (§7.1.2) ───────────────────────────────────────────────────────────────────────────────
export const GameStatusWire = z.enum(["WAITING_FOR_OPPONENT", "IN_PROGRESS", "COMPLETED", "ABORTED", "CANCELLED", "EXPIRED"]);
export type GameStatusWire = z.infer<typeof GameStatusWire>;

/** P8 (phase-08 §7.3 PLAY-4): the reveal after a legend practice game ends. */
export const LegendCompleteExtra = z.object({
  /** null when the member played the non-hero side or the engine moved first. */
  foundLegendMove: z.boolean().nullable(),
  /** Revealed now: "24.Rxd4". */
  legendMoveSan: z.string().max(16).nullable(),
  /** "24.Qc1". */
  userFirstSan: z.string().max(16).nullable(),
  legendMateMove: z.number().int().nullable(),
  teaserKey: z.enum(["found", "different", "other_side", "graded"]),
  next: z.object({ slug: Slug, title: z.string().max(80) }).nullable(),
});
export type LegendCompleteExtra = z.infer<typeof LegendCompleteExtra>;

/**
 * P8 (phase-08 §7.3): `GameSnapshot.legend`, present iff the game's DB mode is `LEGEND_BOT` (the wire mode stays
 * `"BOT"`, IC §0.13). No spoiler: the legend's move from the position is revealed only by `complete`.
 */
export const LegendBlock = z.object({
  slug: Slug,
  /** "Kasparov", "Topalov". */
  heroName: z.string().max(40),
  opponentName: z.string().max(40),
  /** The hero's side in the position. A rematch flips the member's colour, so "as <name>" follows this, not the member. */
  heroSide: z.enum(["w", "b"]),
  heroLiving: z.boolean(),
  legend: z.object({ slug: Slug, short: z.string().max(20) }).nullable(),
  seriesNo: z.number().int().min(1),
  entry: LegendEntry,
  next: z.object({ slug: Slug, title: z.string().max(80) }).nullable(),
  /**
   * fix-r14b item 10: a FINISHED game's PLAY-4 reveal, as `complete` answered it, so the result card keeps "You didn't
   * play a move. Morphy played 10.Nxb5 here." after a reload. Absent while the game is in progress (the spoiler rule).
   */
  reveal: LegendCompleteExtra.optional(),
});
export type LegendBlock = z.infer<typeof LegendBlock>;

/** No `shareSig`: images of games come only from P3's shares (§7.1.6). */
export const GameSnapshot = GameState.extend({
  status: GameStatusWire,
  watchable: z.boolean(),
  /** Epoch ms (the ETag of finished games is built from it). */
  updatedAt: z.number().int().min(0),
  /** Bot journal revision (0 for live games). */
  rev: z.number().int().min(0),
  /** P8: the legend practice block (`LEGEND_BOT` games only). */
  legend: LegendBlock.optional(),
});
export type GameSnapshot = z.infer<typeof GameSnapshot>;

/** 201. */
export const GameCreateResponse = z.object({ game: GameSnapshot });
export type GameCreateResponse = z.infer<typeof GameCreateResponse>;

export const GameDetailResponse = z.object({
  snapshot: GameSnapshot,
  /** A finished rated game's rating changes, to a player of it ("Blitz 1184 → 1192 (+8)"); null otherwise. */
  ratings: RatingPair.nullable(),
  /** To a player of an open casual game: a rated pairing the pair cap made casual (the reason the screen gives). */
  pairCapped: z.boolean(),
  /** The legend position the game started from (`/legends/positions/{slug}`); null for any other start. */
  positionSlug: Slug.nullable(),
});
export type GameDetailResponse = z.infer<typeof GameDetailResponse>;

// ── POST /api/games/[ref]/checkpoint and /complete (bot games, §7.1.3–§7.1.4) ───────────────────────────────────
export const Assists = z.object({ hints: z.number().int().min(0).max(10_000), undos: z.number().int().min(0).max(10_000) });
export type Assists = z.infer<typeof Assists>;

const clocksMatchMoves = (b: { moves: unknown[]; clocksMs: unknown[] }) =>
  b.clocksMs.length === 0 || b.clocksMs.length === b.moves.length;
const CLOCKS_ISSUE = { message: "clocksMs must be empty or as long as moves", path: ["clocksMs"] };

/** JSON or text/plain (sendBeacon), ≤ 8 KB. 204 on success and when the rev guard skips the write. */
export const CheckpointBody = z
  .object({
    rev: z.number().int().min(1),
    moves: z.array(Uci).max(BOT_GAME_MAX_MOVES),
    clocksMs: z.array(z.number().int().min(0)).max(BOT_GAME_MAX_MOVES),
    assists: Assists,
  })
  .refine(clocksMatchMoves, CLOCKS_ISSUE);
export type CheckpointBody = z.infer<typeof CheckpointBody>;

export const CompleteResult = z.enum(["w", "b", "draw", "aborted"]);
export type CompleteResult = z.infer<typeof CompleteResult>;

/** ≤ 16 KB. The server adjudicates (§8.16): board-verifiable endings must match the moves. */
export const CompleteBody = z
  .object({
    rev: z.number().int().min(0),
    moves: z.array(Uci).max(BOT_GAME_MAX_MOVES),
    clocksMs: z.array(z.number().int().min(0)).max(BOT_GAME_MAX_MOVES),
    result: CompleteResult,
    method: EndMethod,
    assists: Assists,
    /** Client epoch ms (informational; the server stamps endedAt). */
    endedAtClient: z.number().int().min(0),
    /**
     * fix-r5 F8 (staging 2026-12-16: a reopened game read 14:45 where the clock stood at 14:18 at the resignation): both
     * clocks when the game ended, the side to move's thinking time included. Optional (an older client omits it); the
     * server keeps a value only when it is not above that side's last clock (lib/games/complete-bot-game.server.ts).
     */
    finalClocksMs: z.object({ w: z.number().int().min(0), b: z.number().int().min(0) }).optional(),
  })
  .refine(clocksMatchMoves, CLOCKS_ISSUE);
export type CompleteBody = z.infer<typeof CompleteBody>;

/**
 * The analysis seed of a finished game (phase-03 §5.8): the game-over card writes it into `qk.review.status(ref)`.
 * A fresh finish answers `queued` (≥ 6 plies) or `skipped` (shorter, or aborted); an idempotent replay answers the
 * game's current `analysisStatus` (`none` for a game finished before P3, or any later state).
 */
export const CompleteAnalysis = z.object({
  status: AnalysisStatusWire,
  /** Seconds until the review is likely ready; null when not queued. */
  etaSec: z.number().int().min(0).nullable(),
});
export type CompleteAnalysis = z.infer<typeof CompleteAnalysis>;


/** 200. An already finished game answers its stored result with `Idempotent-Replayed: true`. */
export const CompleteResponse = z.object({
  status: z.enum(["COMPLETED", "ABORTED"]),
  outcome: z.enum(["WHITE", "BLACK", "DRAW", "NONE"]),
  method: EndMethod,
  analysis: CompleteAnalysis,
  /**
   * The legend block of a legend-bot game (§4.7), from the facts the same `complete` writes (P3-D24); null for every
   * other game.
   */
  comparison: LegendSummaryDTO.nullable(),
  /** P8: `LEGEND_BOT` games only. */
  legend: LegendCompleteExtra.optional(),
});
export type CompleteResponse = z.infer<typeof CompleteResponse>;

/** `GET /api/games/[ref]/pgn` body: PGN text (`text/x-chess-pgn`), attachment, `private, no-store`. */
export const PgnText = z.string();

// ── G1 `GET /api/me/games` (phase-03 §5.10, §7.1, §9.3; keyset on `game_players."endedAt"`, P3-D25) ─────────────
export const GameResultFilter = z.enum(GAME_RESULT_FILTERS);
export type GameResultFilter = z.infer<typeof GameResultFilter>;

export const GameTcFilter = z.enum(GAME_TC_FILTERS);
export type GameTcFilter = z.infer<typeof GameTcFilter>;

/** The wire query: csv lists as written in the URL (`?result=win,draw&tc=blitz`). Parse with gamesFilterOf(). */
export const GamesQuery = z.object({
  q: z.string().trim().max(GAMES_SEARCH_MAX).optional(),
  /** csv of win, loss, draw. */
  result: z.string().max(40).optional(),
  /** csv of bullet, blitz, rapid, classical. */
  tc: z.string().max(60).optional(),
  /** `1`/`true`: only games with moments to review. */
  moments: z.stringbool().optional(),
  cursor: CursorParam,
  /** 0 = counts only (`meta.filteredTotal`, `meta.counts`), no rows. */
  limit: z.coerce.number().int().min(0).max(GAMES_PAGE_LIMIT).default(GAMES_PAGE_LIMIT),
  /** P4 (phase-04 §4.11): one source tab (`replay`, `chesscom`, `lichess`); absent = All. */
  source: GameSourceWire.optional(),
  /** P10 (phase-10 §7.1 G1, WP1): csv of `replay,chesscom,lichess` (the profile Games tab's source chips). */
  src: z
    .string()
    .max(30)
    .regex(/^(replay|chesscom|lichess)(,(replay|chesscom|lichess))*$/)
    .optional(),
  /** P10: `1`/`true` = only games against a legend (`mode = LEGEND_BOT`). */
  legend: z.stringbool().optional(),
  /** P12 (phase-12 plan §4.8): one arena's games by its slug (the results page's "Review My Games"). */
  tournament: z.string().trim().toLowerCase().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  /**
   * fix-r13 item 1: a `/games?sel=<ref>` deep link's game, read by ref whatever page it is on (`meta.selected`). Only
   * the viewer's own finished games; any other ref answers `selected: null` (never another member's game).
   */
  sel: z.string().regex(/^[a-z0-9]{1,64}$/i).optional(),
});
export type GamesQuery = z.infer<typeof GamesQuery>;

/** One archive row. Dates come from `game_players."endedAt"`; the label is rendered in `viewer.timeZone ?? "UTC"`. */
export const GameRowDTO = z.object({
  ref: Ref,
  color: Color,
  result: GameResultFilter,
  /**
   * fix-r6 (staging 6065f6db m8: "TestPool22 E2E (2056)" for a "2056?" player): `provisional` marks a member opponent
   * who had fewer than 5 rated games in the game's pool when it started (the review cards' rule); absent otherwise.
   */
  opponent: z.object({ name: z.string().min(1).max(120), rating: z.number().int().nullable(), kind: PlayerKind, provisional: z.boolean().optional() }),
  /** The review headline ("Missed Rxf5 · move 19"); null until done. */
  headline: z.string().max(80).nullable(),
  opening: Opening.nullable(),
  /** A legend or opening position's title, for games that started from one. */
  positionTitle: z.string().max(160).nullable(),
  tc: z.object({ label: z.string().max(40), timeClass: TimeClassWire.nullable() }),
  playedAt: IsoDateTime,
  playedAtLabel: z.string().max(40),
  /** P9 fills it; null in P3 (rendered "—"). */
  ratingDelta: z.number().int().nullable(),
  source: GameSourceWire,
  /** `games.fen`: the final position (the aside's static board). */
  finalFen: FenLoose,
  analysisStatus: AnalysisStatusWire,
  momentsCount: z.number().int().min(0).max(3),
  accuracy: z.number().int().min(0).max(100).nullable(),
  /** A legend game with a comparison row (the Compare button and the `C` key). */
  hasComparison: z.boolean(),
});
export type GameRowDTO = z.infer<typeof GameRowDTO>;

export const GamesListResponse = z.array(GameRowDTO).max(GAMES_PAGE_LIMIT);
export type GamesListResponse = z.infer<typeof GamesListResponse>;

/** fix-r13 item 1: `meta.selected` when the request named `sel` (the row, and whether the current filter shows it). */
export const GamesSelected = z.object({ row: GameRowDTO, inFilter: z.boolean() }).nullable();
export type GamesSelected = z.infer<typeof GamesSelected>;

/**
 * G1 `meta`. Page 1 (no cursor) and `limit=0` carry `filteredTotal` and `counts`; later pages only `nextCursor`
 * (AP-38). The cursor is opaque base64url `[1, endedAt ISO, gameId]` (cursor.ts).
 */
export const GamesPageMeta = z.object({
  nextCursor: z.string().nullable(),
  filteredTotal: z.number().int().min(0).optional(),
  /** `all` since P3; the per-source tab counts since P4 (optional: an older handler sends `all` only). */
  counts: z
    .object({
      all: z.number().int().min(0),
      replay: z.number().int().min(0).optional(),
      chesscom: z.number().int().min(0).optional(),
      lichess: z.number().int().min(0).optional(),
    })
    .optional(),
  /** fix-r13: present when the request named `sel`. */
  selected: GamesSelected.optional(),
});
export type GamesPageMeta = z.infer<typeof GamesPageMeta>;
