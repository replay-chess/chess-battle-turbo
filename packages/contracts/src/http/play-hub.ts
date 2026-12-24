import { z } from "zod";
import { Ref } from "./common";
import { TcPreset } from "./preferences";

/**
 * The Play hub and the resume check of a legend practice game for clients that do not render `/play` and
 * `/play/legend/<slug>` (native apps, docs/native/analysis/10 B1 and B2). Handlers: WEB/app/api/play/hub/route.ts and
 * WEB/app/api/play/legend/[slug]/resume/route.ts. The same loader as the page (WEB/features/play/hub/load-hub.server.ts):
 * no spoiler (`pgn`, `legendMove*`), no id, no email. The remembered choices are `GET /api/me/preferences`.
 */

const Side = z.enum(["w", "b"]);

/** The Legend tab's row. */
export const PlayHubPosition = z.object({
  /** P8's editorial slug (`legendPractice`), else a position's referenceId (a cuid). */
  slug: z.string().min(1).max(80),
  fen: z.string().max(100),
  /** The side the member plays by default. */
  heroSide: Side,
  /** The position's own clock as one of the nine presets, or null when it is another. */
  tc: TcPreset.nullable(),
  /** "Kasparov vs Topalov" and the line under it. */
  name: z.string(),
  sub: z.string(),
  theme: z.string().nullable(),
  /** The surnames for "plays Topalov's side". */
  whiteName: z.string(),
  blackName: z.string(),
  /** The search fields. */
  white: z.string(),
  black: z.string(),
  event: z.string().nullable(),
  year: z.number().int().nullable(),
  themes: z.array(z.string()),
  sideToMove: Side,
  /** The board's accessible name. */
  label: z.string(),
});
export type PlayHubPosition = z.infer<typeof PlayHubPosition>;

/** The Online tab's legend position of the day (UTC). */
export const PlayHubPod = PlayHubPosition.pick({ slug: true, fen: true, name: true, sub: true, label: true });
export type PlayHubPod = z.infer<typeof PlayHubPod>;

/** One rating pool: the effective rating (1500 while nothing is known: `known` false). */
export const PlayHubRating = z.object({ rating: z.number().int(), games: z.number().int().min(0), known: z.boolean() });
export type PlayHubRating = z.infer<typeof PlayHubRating>;

/** The viewer's open human game: the "Game in progress" banner, and the game to open after a missed match event. */
export const PlayHubLiveGame = z.object({
  ref: Ref,
  mode: z.enum(["ONLINE", "FRIEND", "TOURNAMENT"]),
  status: z.enum(["WAITING_FOR_OPPONENT", "IN_PROGRESS"]),
  /** The viewer's colour. */
  color: Side,
  /** Null while a friend has not joined. */
  opponentName: z.string().nullable(),
});
export type PlayHubLiveGame = z.infer<typeof PlayHubLiveGame>;

/** `GET /api/play/hub`. */
export const PlayHubData = z.object({
  /**
   * True: `positions` are the verified practice set and a Legend game is `mode: "LEGEND_BOT"` from
   * `{kind: "legend_position", slug}`. False (`learn-v3` off): the older list, a bot game from the position.
   */
  legendPractice: z.boolean(),
  /** In practice order; may be empty. */
  positions: z.array(PlayHubPosition),
  /** The slugs a Friend challenge may be rated from (balanced positions). */
  ratedSlugs: z.array(z.string()),
  /** Null when the Online tab's legend option is hidden (flag off, or too few balanced positions). */
  pod: PlayHubPod.nullable(),
  ratings: z.object({ BULLET: PlayHubRating, BLITZ: PlayHubRating, RAPID: PlayHubRating }),
  liveGame: PlayHubLiveGame.nullable(),
  /** Epoch milliseconds. */
  serverNow: z.number().int().min(0),
});
export type PlayHubData = z.infer<typeof PlayHubData>;

export const LegendResumeParams = z.object({ slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80) });
export type LegendResumeParams = z.infer<typeof LegendResumeParams>;

/** `GET /api/play/legend/{slug}/resume`: the viewer's unfinished practice game of this position (`/game/<ref>`), or null. */
export const LegendResumeData = z.object({ gameRef: Ref.nullable() });
export type LegendResumeData = z.infer<typeof LegendResumeData>;
