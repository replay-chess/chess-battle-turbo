// The Play hub's legend-practice seam, client-safe half (phase-09 plan §2.3 row P8, §4.1 Legend tab; P9
// interface-check §6). This module and its server half (`legend-source.ts`) are the ONE place the hub, the challenge
// and share creators and the queue's bot fallback touch legend positions. The types carry Phase 8's field names
// (phase-08 plan §7.1 `PositionCard` / `PositionDetail`). Two play targets, chosen per call by `practice`:
//
//   practice (the slug is a Phase 8 catalogue slug; the hub with `learn-v3` on)
//          /play/legend/<slug>?entry=playhub&color=w|b — P8's entry route (S14): study phase, "Legend practice",
//          Next Position; it resumes an unfinished game or creates one (PLAY-1 `LEGEND_BOT`, the position's clock)
//   bot    (a `ChessPosition.referenceId`: `learn-v3` off, challenges, shares, the queue's legend pool)
//          POST /api/games {mode: "BOT", start: {kind: "position", positionRef}} → /game/<ref>
//
// No zod, no server imports: the hub's client bundle imports it.
import type { GameCreateInput } from "@repo/contracts/http/games";
import type { Side } from "@repo/contracts/socket/game";

/** `{initialSeconds, incrementSeconds}` (P2's TimeControl, never null here). */
export type PositionTc = { initialSeconds: number; incrementSeconds: number };

/** Phase 8's planned public card (`CT/http/catalog.ts` `PositionCard`). No `pgn`, no `legendMove*` (spoilers). */
export type PositionCard = {
  /** P8's editorial slug (the catalogue), or `ChessPosition.referenceId` (a cuid) from the pre-P8 reader. */
  slug: string;
  white: string;
  black: string;
  event: string | null;
  year: number | null;
  fen: string;
  sideToMove: Side;
  /** The side the member plays by default (the legend's side). */
  heroSide: Side;
  /** Lower-case theme keys ("attack", "sacrifice", "endgame"). */
  themes: string[];
  blurb: string | null;
  /** The position's default time control. */
  tc: PositionTc;
  /** a11y: "Garry Kasparov vs Veselin Topalov, Wijk aan Zee 1999. White to move." */
  label: string;
  /** ISO time; a future value hides the card (P8 D8-17). Always null today. */
  availableFrom: string | null;
};

export type LegendRef = { slug: string; name: string; living: boolean };

/** Phase 8's planned `PositionDetail` (still no spoilers). */
export type PositionDetail = PositionCard & {
  title: string | null;
  round: string | null;
  ecoCode: string | null;
  openingName: string | null;
  legendRefs: { white: LegendRef | null; black: LegendRef | null };
  /** The moves before the position, space-separated ("e4 e5 Nf3 …"). */
  prefixSans: string;
  startPly: number;
  hasExplanation: boolean;
};

/** The hub's Legend list (≤ 50 cards, practice order). `nextCursor` is null: the list is complete (no CAT-5 branch). */
export type PracticePositions = { items: PositionCard[]; nextCursor: null };

/** Spoiler keys that must never appear in a card or a detail that reaches a browser. */
export const SPOILER_KEYS = ["pgn", "legendMoveUci", "legendMoveSan", "legendMateMove"] as const;

/** Where the hub's Legend CTA comes from (P8 `LegendEntry` "playhub"; other P9 surfaces pass their own). */
export type LegendFrom = "playhub" | "share" | "challenge" | "queue";

export type LegendPlayOptions = {
  /** The member's colour; "random" is resolved when the target is built. */
  color: Side | "random";
  tc: PositionTc;
  from: LegendFrom;
  /** Bot strength (ladder step); the server picks the viewer's level when absent. */
  botElo?: number;
  /**
   * The slug is a Phase 8 catalogue slug and P8's practice route serves this member (`learn-v3` on): play through
   * `/play/legend/<slug>`. Absent or false: a bot game from the position (`slug` is a `referenceId`).
   */
  practice?: boolean;
};

const sideOf = (color: Side | "random", random: () => number): Side =>
  color === "random" ? (random() < 0.5 ? "w" : "b") : color;

/** "5+3" for a time control. */
export function tcKey(tc: PositionTc): string {
  return `${Math.round(tc.initialSeconds / 60)}+${tc.incrementSeconds}`;
}

/**
 * Phase 8's entry route for a practice position: `entry=playhub` (P8's `LegendEntry` for every Phase 9 surface) and
 * the colour (a random choice resolved here; P8's page takes `w` or `b` only). P8 plays every practice game at the
 * position's own clock (PLAY-1 `LEGEND_BOT`), so no `tc` is sent.
 */
export function legendPlayHref(slug: string, opts: Pick<LegendPlayOptions, "color">, random: () => number = Math.random): string {
  const q = new URLSearchParams({ entry: "playhub", color: sideOf(opts.color, random) });
  return `/play/legend/${encodeURIComponent(slug)}?${q.toString()}`;
}

/** The POST /api/games body that starts a bot game from the position today (P2 `GameCreateBody`). */
export function startLegendBotBody(slug: string, opts: LegendPlayOptions, random: () => number = Math.random): GameCreateInput {
  return {
    mode: "BOT",
    start: { kind: "position", positionRef: slug },
    color: sideOf(opts.color, random),
    tc: { initialSeconds: opts.tc.initialSeconds, incrementSeconds: opts.tc.incrementSeconds },
    ...(opts.botElo !== undefined ? { botElo: opts.botElo } : {}),
    reason: "new",
  };
}

/**
 * What the Legend CTA does: navigate to P8's entry page, which creates (or resumes) the practice game, or create a bot
 * game from the position here (POST the body, then go to `/game/<ref>`). Callers use only this.
 */
export type LegendPlayTarget =
  | { kind: "create"; body: GameCreateInput; gameHref: (ref: string) => string }
  | { kind: "navigate"; href: string };

export function legendPlayTarget(slug: string, opts: LegendPlayOptions, random: () => number = Math.random): LegendPlayTarget {
  if (opts.practice) return { kind: "navigate", href: legendPlayHref(slug, opts, random) };
  return { kind: "create", body: startLegendBotBody(slug, opts, random), gameHref: (ref) => `/game/${encodeURIComponent(ref)}` };
}

/**
 * A position's identity across the two slug spaces (P8 slug, referenceId): the FEN's placement, side, castling and
 * en-passant fields. The generated `LEGEND_POOL` names the slugs of the reader it was built from; a hub card or a
 * challenge in the other space finds its pool entry by this key.
 */
export const fenKey = (fen: string): string => fen.trim().split(/\s+/).slice(0, 4).join(" ");

const fold = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

/**
 * The Legend search (§4.1 `search_empty`; P8 CAT-5 rule): every query token is a prefix of some token of the card's
 * players, event, year or themes, accent- and case-insensitive. A query under 2 characters matches everything.
 */
export function filterPositions<T extends Pick<PositionCard, "white" | "black" | "event" | "year" | "themes">>(
  items: readonly T[],
  query: string,
): T[] {
  const q = fold(query.trim());
  if (q.length < 2) return [...items];
  const tokens = q.split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.length === 0) return [...items];
  return items.filter((p) => {
    const words = fold([p.white, p.black, p.event ?? "", p.year != null ? String(p.year) : "", ...p.themes].join(" "))
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    return tokens.every((t) => words.some((w) => w.startsWith(t)));
  });
}
