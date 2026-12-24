// The hub's first-paint props (phase-09 plan §5.3 hub row "Props: HubInitial"). Pure shaping, no I/O: the server
// loader (`load-hub.server.ts`) reads the rows, the demo route (`/dev/ui/play/hub`) builds the same shape from
// fixtures, and the unit tests check the shaping. Everything here crosses into the client bundle as props, so it
// carries no spoilers (`pgn`, `legendMove*`), no ids and no email.
import type { Side } from "@repo/contracts/socket/game";
import type { PlayPrefs } from "@repo/contracts/http/preferences";
import type { LegendPoolEntry } from "@repo/game-core/matchmaking/types";
import { startIsRated } from "@repo/game-core/rating/rules";
import { presetOf, type RatingPool, type TcPreset } from "@repo/game-core/rules/timeClass";
import { fenKey, type PositionCard } from "@/lib/play/legend-play";
import type { HubOverrides, HubPosition } from "./hub-state";
import { positionName, positionSub, themeLabel } from "./hub-copy";

/** A Legend list row (the card fields the hub shows). */
export type HubPositionCard = HubPosition & {
  /** The position's own clock as a hub preset ("3+2"), or null when it is not one of the nine (P8 practice games use it). */
  tc: TcPreset | null;
  name: string;
  sub: string;
  theme: string | null;
  /** The engine's player ("Topalov") for each side the member might play. */
  whiteName: string;
  blackName: string;
  /** The search fields (`filterPositions`). */
  white: string;
  black: string;
  event: string | null;
  year: number | null;
  themes: string[];
  sideToMove: Side;
  /** The board's accessible name. */
  label: string;
};

/** The Online tab's legend position of the day (the queue's board shows the same one). */
export type HubPodPosition = { slug: string; fen: string; name: string; sub: string; label: string };

export type HubRating = { rating: number; games: number; known: boolean };

export type HubSource = "nav" | "home" | "game_over" | "deeplink";

export type HubInitial = {
  positions: HubPositionCard[];
  /**
   * The Legend CTA opens Phase 8's practice route `/play/legend/<slug>` (`learn-v3` on: `positions` are P8's verified
   * practice set by P8 slug); false: a bot game from the position (`positions` are the pre-P8 list by referenceId).
   */
  legendPractice: boolean;
  /** Practice positions a Friend challenge may be rated from (balanced: in `LEGEND_POOL`). */
  ratedSlugs: string[];
  /** Null when the Online legend option is hidden (flag off, or fewer than 3 balanced positions). */
  pod: HubPodPosition | null;
  ratings: Record<RatingPool, HubRating>;
  liveGame: { ref: string; opponentName: string | null } | null;
  prefs: { play: PlayPrefs; version: number; updatedAt: string | null };
  user: { ref: string; name: string; avatarUrl: string | null };
  /** The plan price for the `limit` banner's Renew. */
  price: { priceCents: number | null; interval: "month" | "year" | null } | null;
  overrides: HubOverrides;
  source: HubSource;
};

/** The surname the opponent bar names ("plays Topalov’s side"). */
const sideName = (full: string): string => {
  const n = full.trim();
  return /\s(&|and)\s/i.test(n) || !n.includes(" ") ? n : n.split(/\s+/).pop()!;
};

export function toHubCard(card: PositionCard): HubPositionCard {
  return {
    slug: card.slug,
    fen: card.fen,
    heroSide: card.heroSide,
    tc: presetOf(card.tc),
    name: positionName(card),
    sub: positionSub(card),
    theme: themeLabel(card.themes),
    whiteName: sideName(card.white),
    blackName: sideName(card.black),
    white: card.white,
    black: card.black,
    event: card.event,
    year: card.year,
    themes: [...card.themes],
    sideToMove: card.sideToMove,
    label: card.label,
  };
}

export function toPod(entry: LegendPoolEntry, card: HubPositionCard | null): HubPodPosition {
  if (card) return { slug: entry.slug, fen: entry.fen, name: card.name, sub: card.sub, label: card.label };
  const move = entry.sideToMove === "w" ? "White to move" : "Black to move";
  const where = [entry.event, entry.year != null ? String(entry.year) : null].filter(Boolean).join(" ");
  return {
    slug: entry.slug,
    fen: entry.fen,
    name: entry.name,
    sub: where ? `${where} · ${move}` : move,
    label: `${entry.name}${where ? `, ${where}` : ""}. ${move}.`,
  };
}

/** The hub's three pool ratings: the effective rating as a whole number (1500 when nothing is known), and whether it is known. */
export function hubRatings(
  ratings: readonly { pool: RatingPool; rating: number; games: number; source: "row" | "seed" | "default" }[] | undefined,
): Record<RatingPool, HubRating> {
  const of = (pool: RatingPool): HubRating => {
    const r = ratings?.find((x) => x.pool === pool);
    return r ? { rating: Math.round(r.rating), games: r.games, known: r.source !== "default" } : { rating: 1500, games: 0, known: false };
  };
  return { BULLET: of("BULLET"), BLITZ: of("BLITZ"), RAPID: of("RAPID") };
}

/** `?src=home|game_over` (Home and the game-over card link with it), else a deep link when the URL chose anything. */
export function hubSource(src: string | undefined, hasParams: boolean): HubSource {
  if (src === "home" || src === "game_over") return src;
  return hasParams ? "deeplink" : "nav";
}

/** What the loader read (or a test, or the demo route, built). */
export type HubSources = {
  practice: readonly PositionCard[];
  /** `practice` is Phase 8's catalogue and the Legend CTA plays P8's route (`HubInitial.legendPractice`). */
  legendPractice: boolean;
  legendPool: readonly LegendPoolEntry[];
  /** `online-legend-pool`. */
  legendPoolFlag: boolean;
  liveGame: { ref: string; opponentName: string | null } | null;
  prefs: HubInitial["prefs"];
  viewer: {
    ref: string;
    name: string;
    avatarUrl: string | null;
    ratings?: readonly { pool: RatingPool; rating: number; games: number; source: "row" | "seed" | "default" }[];
    price: HubInitial["price"];
  };
  params: Record<string, string | string[] | undefined>;
  now: Date;
};

/** The hub's props from what the loader read. */
export function buildHubInitial(src: HubSources, deps: { positionOfTheDay: <T>(now: Date, pool: readonly T[]) => T; usable: (pool: readonly unknown[]) => boolean; overrides: HubOverrides }): HubInitial {
  // Cards flagged for a later day (P8 `availableFrom`) never reach the picker.
  const nowMs = src.now.getTime();
  const positions = src.practice.filter((c) => c.availableFrom === null || Date.parse(c.availableFrom) <= nowMs).map(toHubCard);
  // `LEGEND_POOL` holds the balanced positions only (|cp| ≤ 150, generated); a Friend game from one of them may be rated.
  // The pool names the slugs of the reader it was generated from: a card of the other slug space matches by FEN.
  const balanced = src.legendPool.filter((e) => startIsRated({ kind: "legend", balanceCp: e.balanceCp }));
  const balancedFens = new Set(balanced.map((e) => fenKey(e.fen)));
  const ratedSlugs = positions.filter((p) => balanced.some((e) => e.slug === p.slug) || balancedFens.has(fenKey(p.fen))).map((p) => p.slug);
  let pod: HubPodPosition | null = null;
  if (src.legendPoolFlag && deps.usable(balanced)) {
    const entry = deps.positionOfTheDay(src.now, balanced);
    pod = toPod(entry, positions.find((p) => p.slug === entry.slug || fenKey(p.fen) === fenKey(entry.fen)) ?? null);
  }
  const src0 = Array.isArray(src.params.src) ? src.params.src[0] : src.params.src;
  const hasParams = Object.keys(src.params).some((k) => k !== "src");
  return {
    positions,
    legendPractice: src.legendPractice,
    ratedSlugs,
    pod,
    ratings: hubRatings(src.viewer.ratings),
    liveGame: src.liveGame,
    prefs: src.prefs,
    user: { ref: src.viewer.ref, name: src.viewer.name, avatarUrl: src.viewer.avatarUrl },
    price: src.viewer.price,
    overrides: deps.overrides,
    source: hubSource(src0, hasParams),
  };
}
