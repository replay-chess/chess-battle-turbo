// HTTP contracts of public player profiles (phase-10 plan §7.1 PLY-1…8, ME-19…21, §7.2 players.ts; D1, D3, D4, D8).
// The public bodies (PLY-1…6) are the same for every caller and never contain viewer-specific data (D1): the route
// reads no session and is CDN-cached under the tag `player:{usernameKey}`. Per-viewer bits come from PLY-7
// (`no-store`). Registry entries: registry/account.ts.
import { z } from "zod";
import { CursorParam, IsoDateTime, Ref } from "./common";
import { GameRowDTO } from "./games";
import { TIME_CLASS_SLUGS } from "./p04-plain";
import { PROFILE_VISIBILITIES, USERNAME_RE } from "./profile.rules";

/** A rating pool on the wire (= P2 TimeClass, lower-cased; the same list as P4's linked-account pools). */
export const Pool = z.enum(TIME_CLASS_SLUGS);
export type Pool = z.infer<typeof Pool>;
/** Fallback pool when a player has no rated games in 90 days (§5.2). */
export const DEFAULT_POOL: Pool = "blitz";

/** A Replay Chess username as typed (§8.6). */
export const ReplayUsername = z.string().regex(USERNAME_RE);
export type ReplayUsername = z.infer<typeof ReplayUsername>;

/** `/api/players/{username}…` path params. Any case is accepted; the handler keys on `lower(username)`. */
export const PlayerParams = z.object({ username: ReplayUsername });
export type PlayerParams = z.infer<typeof PlayerParams>;

export const PlayerHeadline = z.strictObject({ label: z.string().max(40), rating: z.number().int() });

export const PlayerCard = z.strictObject({
  username: ReplayUsername,
  displayName: z.string().max(24),
  initials: z.string().max(2),
  avatarUrl: z.url().max(500).nullable(),
  headline: PlayerHeadline.nullable(),
});
export type PlayerCard = z.infer<typeof PlayerCard>;

/** A rating history series: ≤ 60 points over 90 days, `[epochSeconds, rating]`. */
export const RATING_HISTORY_MAX_POINTS = 60;
export const RATING_HISTORY_DAYS = 90;
export const RatingHistory = z.strictObject({
  pool: Pool,
  points: z.array(z.tuple([z.number().int(), z.number().int()])).max(RATING_HISTORY_MAX_POINTS),
  first: z.number().int().nullable(),
  last: z.number().int().nullable(),
  peak: z.number().int().nullable(),
  peakAt: IsoDateTime.nullable(),
  delta: z.number().int().nullable(),
  /** "blitz rating over 90 days, from 1146 to 1184, peak 1231" */
  aria: z.string().max(200),
});
export type RatingHistory = z.infer<typeof RatingHistory>;

export const RatingHistoryQuery = z.object({ pool: Pool.optional() });
export type RatingHistoryQuery = z.infer<typeof RatingHistoryQuery>;

export const MilestoneItem = z.strictObject({
  kind: z.string().max(40),
  key: z.string().max(80),
  title: z.string().max(80),
  detail: z.string().max(160).nullable(),
  fen: z.string().max(100).nullable(),
  href: z.string().max(200).nullable(),
  progress: z.number().int(),
  target: z.number().int(),
  achievedAt: IsoDateTime.nullable(),
});
export type MilestoneItem = z.infer<typeof MilestoneItem>;

/** PLY-5 / ME-21. */
export const MilestonesData = z.object({ achieved: z.array(MilestoneItem).max(100), next: z.array(MilestoneItem).max(20) });
export type MilestonesData = z.infer<typeof MilestonesData>;

export const LINKED_PROVIDERS = ["chesscom", "lichess"] as const;
export const PROFILE_ACCESS = ["full", "limited"] as const;
/** The strengths block appears after this many analysed games. */
export const STRENGTHS_MIN_ANALYSED = 20;

/** PLY-1. The same body for every caller; never contains viewer-specific data (D1). */
export const PlayerPublic = z.strictObject({
  player: PlayerCard.extend({
    /** null when access = limited. */
    bio: z.string().max(160).nullable(),
    countryCode: z.string().length(2).nullable(),
    joinedAt: IsoDateTime,
    visibility: z.enum(PROFILE_VISIBILITIES),
    ratings: z.partialRecord(
      Pool,
      z.strictObject({ rating: z.number().int(), peak: z.number().int(), games: z.number().int(), provisional: z.boolean() }),
    ),
    /** null when access = limited. */
    gamesTotal: z.number().int().nullable(),
    /**
     * fix-r10 item 2: how many of `gamesTotal` are imported (Chess.com, Lichess). Own profile only (another player's
     * total counts Replay games only); the header says "INCL. IMPORTED" only when this is above 0.
     */
    gamesImported: z.number().int().nonnegative().nullable().optional(),
    linked: z
      .array(z.strictObject({ provider: z.enum(LINKED_PROVIDERS), username: z.string().max(40), rating: z.number().int().nullable() }))
      .max(2),
    /** userRef (presence watch, report target). */
    ref: Ref,
  }),
  /** limited = PRIVATE target. */
  access: z.enum(PROFILE_ACCESS),
  /** null when access = limited. */
  overview: z
    .strictObject({
      defaultPool: Pool,
      ratingHistory: RatingHistory.nullable(),
      /** Replay games only (§14 Q3). */
      recentGames: z.array(GameRowDTO).max(6),
      strengths: z
        .strictObject({ costsMost: z.string().max(80), clock: z.string().max(80), strength: z.string().max(80), href: z.string().max(200) })
        .nullable(),
      strengthsProgress: z.strictObject({ analysed: z.number().int(), needed: z.literal(STRENGTHS_MIN_ANALYSED) }),
      milestones: z.array(MilestoneItem).max(4),
    })
    .nullable(),
  states: z.strictObject({ newUser: z.boolean(), notLinked: z.boolean() }),
});
export type PlayerPublic = z.infer<typeof PlayerPublic>;

/** PLY-7. Per-viewer bits, `no-store`. */
export const PlayerViewer = z.strictObject({
  relation: z.enum(["self", "member", "non_member"]),
  /** limited also when the target blocked the viewer (not revealed as such). */
  access: z.enum(PROFILE_ACCESS),
  canChallenge: z.boolean(),
  /** The viewer blocked the target. */
  blocked: z.boolean(),
  /** §8.8; null unless full + member viewer + not self. */
  presenceTicket: z.string().max(400).nullable(),
  h2h: z
    .strictObject({
      w: z.number().int(),
      d: z.number().int(),
      l: z.number().int(),
      /** The report dialog's "optional game". */
      recent: z.array(z.strictObject({ gameRef: Ref, playedAt: IsoDateTime })).max(5),
      last: z.strictObject({ gameRef: Ref, summary: z.string().max(120), playedAt: IsoDateTime, href: z.string().max(200) }).nullable(),
    })
    .nullable(),
});
export type PlayerViewer = z.infer<typeof PlayerViewer>;

export const PLAYER_GAMES_PAGE_LIMIT = 30;
/** `meta.total` is capped (AP-38). */
export const PLAYER_GAMES_TOTAL_CAP = 10_000;
export const PLAYER_GAMES_SOURCES = ["replay", "chesscom", "lichess"] as const;

/** PLY-3 query (and the own Games tab's filter shape). `src` is ignored on PLY-3 (Replay games only). */
export const PlayerGamesQuery = z.object({
  result: z.enum(["win", "loss", "draw"]).optional(),
  src: z
    .string()
    .regex(/^(replay|chesscom|lichess)(,(replay|chesscom|lichess))*$/)
    .optional(),
  legend: z.stringbool().optional(),
  q: z.string().trim().min(2).max(40).optional(),
  pool: Pool.optional(),
  cursor: CursorParam,
  /** 0 = counts only (AP-38). */
  limit: z.coerce.number().int().min(0).max(PLAYER_GAMES_PAGE_LIMIT).default(PLAYER_GAMES_PAGE_LIMIT),
});
export type PlayerGamesQuery = z.infer<typeof PlayerGamesQuery>;

export const PlayerGamesData = z.array(GameRowDTO).max(PLAYER_GAMES_PAGE_LIMIT);
export type PlayerGamesData = z.infer<typeof PlayerGamesData>;
/** PLY-3 `meta`: `total` on page 1 only (no cursor), later pages only `nextCursor`. */
export const PlayerGamesMeta = z.object({
  nextCursor: z.string().nullable(),
  total: z.number().int().min(0).max(PLAYER_GAMES_TOTAL_CAP).optional(),
});
export type PlayerGamesMeta = z.infer<typeof PlayerGamesMeta>;

/** `{ you, band, analysed }` per phase. */
export const PhaseAcc = z.strictObject({ you: z.number().nullable(), band: z.number().nullable(), analysed: z.number().int() });
export type PhaseAcc = z.infer<typeof PhaseAcc>;
/** Stats need this many games in the window. */
export const STATS_MIN_GAMES = 5;

/** PLY-4 / ME-20 (D3: computed on read over ≤ 90 days). */
export const PlayerStatsDTO = z.strictObject({
  pool: Pool,
  window: z.literal("90d"),
  games: z.number().int(),
  wins: z.number().int(),
  draws: z.number().int(),
  losses: z.number().int(),
  /** Template (§8.15). */
  statLine: z.string().max(200).nullable(),
  phases: z.strictObject({ opening: PhaseAcc, middlegame: PhaseAcc, endgame: PhaseAcc }),
  band: z.strictObject({ lo: z.number().int(), hi: z.number().int(), label: z.string().max(40) }).nullable(),
  pendingAnalysis: z.number().int(),
  highlights: z.strictObject({
    highest: z.strictObject({ rating: z.number().int(), at: IsoDateTime }).nullable(),
    bestWin: z
      .strictObject({ opponent: z.string().max(120), rating: z.number().int(), gameRef: Ref, title: z.string().max(20).nullable(), at: IsoDateTime })
      .nullable(),
    bestStreak: z.strictObject({ n: z.number().int(), from: IsoDateTime, to: IsoDateTime }).nullable(),
    avgOpponent: z.number().int().nullable(),
  }),
  byColour: z.strictObject({ whiteScorePct: z.number().int().nullable(), blackScorePct: z.number().int().nullable() }),
  /** games >= STATS_MIN_GAMES */
  enough: z.boolean(),
});
export type PlayerStatsDTO = z.infer<typeof PlayerStatsDTO>;

export const StatsQuery = z.object({ pool: Pool.optional() });
export type StatsQuery = z.infer<typeof StatsQuery>;

/** PLY-6 / PLY-8. */
export const PLAYER_SEARCH_MAX = 8;
export const PlayerSearchQuery = z.object({
  q: z.string().trim().min(2).max(40),
  limit: z.coerce.number().int().min(1).max(PLAYER_SEARCH_MAX).default(5),
});
export type PlayerSearchQuery = z.infer<typeof PlayerSearchQuery>;
export const PlayerSearchData = z.object({ items: z.array(PlayerCard).max(PLAYER_SEARCH_MAX) });
export type PlayerSearchData = z.infer<typeof PlayerSearchData>;

/** The CDN tag of a player's public bodies (D1); purged on profile edits, username changes and deletion. */
export function playerCacheTag(usernameKey: string): string {
  return `player:${usernameKey}`;
}
/** PLY-6's CDN tag. */
export const PLAYER_SEARCH_TAG = "player-search";
/** PLY-1…5 CDN freshness (seconds). */
export const PLAYER_PUBLIC_S_MAXAGE = 60;
export const PLAYER_PUBLIC_SWR = 300;
/** PLY-6. */
export const PLAYER_SEARCH_S_MAXAGE = 300;
