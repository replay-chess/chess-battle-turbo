// The Play hub's legend-practice seam, client-safe half (phase-09 plan §2.3 row P8, §4.1 Legend tab; P9
// interface-check §6). Phase 8 (`/play/legend/[slug]`, `LEGEND_BOT`, the catalogue DTOs) is built in parallel with
// Phase 9, so this module and its server half (`legend-source.ts`) are the ONE place the hub, the challenge and share
// creators and the queue's bot fallback touch legend positions. The types carry Phase 8's planned field names
// (phase-08 plan §7.1 `PositionCard` / `PositionDetail`); the play target is today's P2 route:
//
//   today  POST /api/games {mode: "BOT", start: {kind: "position", positionRef: <slug>}} → /game/<ref>
//          (LEGEND_BOT is refused with mode_not_available until P8's flag), or the legacy page /position/<slug>
//   P8     /play/legend/<slug>?entry=playhub&color=&tc= (P8 creates the game idempotently)
//
// The swap is `build/phase9/handbacks/p8-swap.patch`. No zod, no server imports: the hub's client bundle imports it.
import type { GameCreateInput } from "@repo/contracts/http/games";
import type { Side } from "@repo/contracts/socket/game";

/** `{initialSeconds, incrementSeconds}` (P2's TimeControl, never null here). */
export type PositionTc = { initialSeconds: number; incrementSeconds: number };

/** Phase 8's planned public card (`CT/http/catalog.ts` `PositionCard`). No `pgn`, no `legendMove*` (spoilers). */
export type PositionCard = {
  /** P8: the editorial slug. Today: `ChessPosition.referenceId` (a cuid, accepted by P9's `PositionSlug`). */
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
};

/** P8's route exists (`/play/legend/[slug]`): flipped by the swap patch, never by a flag. */
export const LEGEND_ROUTE_READY = false;

const sideOf = (color: Side | "random", random: () => number): Side =>
  color === "random" ? (random() < 0.5 ? "w" : "b") : color;

/** "5+3" for a time control. */
export function tcKey(tc: PositionTc): string {
  return `${Math.round(tc.initialSeconds / 60)}+${tc.incrementSeconds}`;
}

/**
 * The page that plays a legend position. Today the legacy position page (it offers "Play vs Bot" through the same
 * POST /api/games); after the swap P8's entry route with `entry`, `color` and `tc`.
 */
export function legendPlayHref(slug: string, opts: LegendPlayOptions, random: () => number = Math.random): string {
  if (!LEGEND_ROUTE_READY) return `/position/${encodeURIComponent(slug)}`;
  const q = new URLSearchParams({ entry: opts.from, color: sideOf(opts.color, random), tc: tcKey(opts.tc) });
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
 * What the Legend CTA does: create the game here (today: POST the body, then go to `/game/<ref>`), or navigate to
 * P8's entry page, which creates it. The hub calls only this, so the swap changes no hub code.
 */
export type LegendPlayTarget =
  | { kind: "create"; body: GameCreateInput; gameHref: (ref: string) => string }
  | { kind: "navigate"; href: string };

export function legendPlayTarget(slug: string, opts: LegendPlayOptions, random: () => number = Math.random): LegendPlayTarget {
  if (LEGEND_ROUTE_READY) return { kind: "navigate", href: legendPlayHref(slug, opts, random) };
  return { kind: "create", body: startLegendBotBody(slug, opts, random), gameHref: (ref) => `/game/${encodeURIComponent(ref)}` };
}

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
