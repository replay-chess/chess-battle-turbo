// HTTP contract of Home (phase-05 plan §4.1, §7.1 HOME-1 `GET /api/home`, §9.4: ≤ 6 KB raw, ≤ 2.5 KB gzip).
// The registry entry lives in registry/home.ts. Shell states (`payment_failed`, `trial`) come from the viewer
// payload, not from here; `import_running` is `import !== null`; `loading` is the page's loading.tsx.
// Every label is formatted on the server in the viewer's zone.
import { z } from "zod";
import { Color, FenLoose, IsoDateTime, Ref } from "./common";
import { ItemKey, LastMove, NextBatch } from "./train";

export const HOME_RECENT_MAX = 8;
export const HOME_BANK_THUMBS = 4;

export const GameResultW = z.enum(["win", "loss", "draw"]);
export type GameResultW = z.infer<typeof GameResultW>;

export const HomeContinue = z.object({
  /** `moments`: the first key moment on the board; `clean`: no moments ("Clean game · accuracy 92"); `analysing`. */
  kind: z.enum(["moments", "clean", "analysing"]),
  gameRef: Ref,
  /** The position before the first key moment (replayed on the server), else the final position. */
  fen: FenLoose,
  orient: Color,
  lastMove: LastMove.nullable(),
  opponent: z.string().max(40),
  opponentRating: z.number().int().nullable(),
  result: GameResultW,
  /** "You lost on move 28." */
  endMove: z.number().int().min(0),
  openingName: z.string().max(120).nullable(),
  /** "today", "yesterday", "Oct 27". */
  whenLabel: z.string().max(16),
  keyMomentCount: z.number().int().min(0).max(3),
  accuracy: z.number().int().min(0).max(100).nullable(),
  analysis: z.object({
    status: z.enum(["queued", "running", "done", "failed"]),
    done: z.number().int().min(0),
    total: z.number().int().min(0),
  }),
});
export type HomeContinue = z.infer<typeof HomeContinue>;

/** `new_user`: the featured legend position ("Play the Opera Game", `/position/[ref]` until P8). */
export const HomeStartHere = z.object({
  href: z.string().startsWith("/").max(200),
  fen: FenLoose,
  orient: Color,
  title: z.string().max(80),
  blurb: z.string().max(300),
  ariaLabel: z.string().max(160),
});
export type HomeStartHere = z.infer<typeof HomeStartHere>;

export const HomeBankThumb = z.object({ cardRef: ItemKey, fen: FenLoose, orient: Color, label: z.string().max(120) });
export type HomeBankThumb = z.infer<typeof HomeBankThumb>;

export const HomeBank = z.object({
  due: z.number().int().min(0),
  total: z.number().int().min(0),
  /** "Review 4 · About 3 min": round(0.75 n), min 1. */
  estMin: z.number().int().min(0),
  /**
   * "Loose pieces is your most common mistake (7 in bank)." P6 (phase-06 plan §7.1.5) adds the optional `source`:
   * `weakness` = the top row of a READY profile that compares the member with the rating band ("Missed forks is your
   * top weakness (12 in bank)."); `profile` (FIX-4, D-P6-FIX4-1) = the top row of a most-frequent or own-only READY
   * profile, which ranks nothing against the band ("Missed forks is your most common mistake (12 in bank)."); `bank` =
   * the P5 bank fallback (the same words: the bank's most common mistake PATTERN, FIX-5); `phase` (FIX-5, D-P6-FIX5-4)
   * = no pattern has cards, only a game phase: "15 of your 40 bank positions are from the middlegame." (a phase is not a
   * mistake). `n` is the in-bank count either way.
   */
  topTheme: z
    .object({ label: z.string().max(40), n: z.number().int().min(0), source: z.enum(["weakness", "profile", "bank", "phase"]).optional() })
    .nullable(),
  thumbs: z.array(HomeBankThumb).max(HOME_BANK_THUMBS),
  nextBatch: NextBatch.nullable(),
});
export type HomeBank = z.infer<typeof HomeBank>;

export const HomeWeek = z.object({
  /** Monday → Sunday of the local week: played or trained that day. */
  days: z.array(z.boolean()).length(7),
  games: z.number().int().min(0),
  puzzles: z.number().int().min(0),
  /** "Played Monday to Thursday this week". */
  aria: z.string().max(120),
});
export type HomeWeek = z.infer<typeof HomeWeek>;

export const HomeRecentGame = z.object({
  gameRef: Ref,
  result: GameResultW,
  opponent: z.string().max(40),
  opponentRating: z.number().int().nullable(),
  /** `GamePlayer.headline` ("Missed Rxf5 · move 19"). */
  chip: z.string().max(80).nullable(),
  dateLabel: z.string().max(16),
});
export type HomeRecentGame = z.infer<typeof HomeRecentGame>;

/** P4's import status, reduced to the Home row ("IMPORTING 212 / 480 GAMES · Chess.com · about 2 min left"). */
export const HomeImport = z.object({
  provider: z.enum(["chesscom", "lichess"]),
  imported: z.number().int().min(0),
  total: z.number().int().min(0).nullable(),
  etaSec: z.number().int().min(0).nullable(),
});
export type HomeImport = z.infer<typeof HomeImport>;

/**
 * P9 (phase-09 plan 4.9, R27): the Home rating lines. `headline` is the header stat ("Blitz 1184", "Blitz 1102?" while
 * provisional); `week` is the This-week line ("Blitz 1176 → 1184 since Monday"), null without a rated game of the
 * headline pool this local week.
 */
export const HomeRatingLabel = z.object({
  headline: z.string().max(24),
  week: z.string().max(48).nullable(),
});
export type HomeRatingLabel = z.infer<typeof HomeRatingLabel>;

export const HomeData = z.object({
  /** The server's clock at this answer (native 07 §18.1). */
  serverNow: IsoDateTime.optional(),
  state: z.enum(["populated", "new_user"]),
  greeting: z.object({ part: z.enum(["morning", "afternoon", "evening"]), name: z.string().max(40) }),
  stats: z.object({
    gamesThisWeek: z.number().int().min(0),
    /**
     * P9: present only while `play-hub-v3` is on for the viewer (absent with it off: the P5 payload unchanged, and an
     * older client strips nothing it reads); null hides the stat (no rating row and no seed). Optional for version skew.
     */
    ratingLabel: HomeRatingLabel.nullable().optional(),
  }),
  continue: HomeContinue.nullable(),
  startHere: HomeStartHere.nullable(),
  bank: HomeBank,
  week: HomeWeek,
  recent: z.array(HomeRecentGame).max(HOME_RECENT_MAX),
  import: HomeImport.nullable(),
  hasLinkedAccount: z.boolean(),
});
export type HomeData = z.infer<typeof HomeData>;
