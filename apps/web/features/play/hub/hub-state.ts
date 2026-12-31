// The Play hub's selection (phase-09 plan §4.1 "Route", §5.3 hub row, §8.11). Pure: URL params + the remembered
// preferences (`prefs.play`, WP-H's store) + the server's context → what the hub shows and what its CTA does. Shared
// with `/play/online`'s parser (`parseTc`). No zod and no server imports: the hub's client bundle imports it.
//
// Precedence for every option: the URL (or a choice made in this tab, which is written to the URL) → `prefs.play` →
// the constant default. Only the choices made here are written back to the URL (`history.replaceState`), so a sibling
// tab's change (BroadcastChannel) still shows in a tab that never touched that option.
import type { GameCreateInput } from "@repo/contracts/http/games";
import type { ChallengeCreateInput } from "@repo/contracts/http/challenges";
import type { PlayPrefs, PlayPrefsPatch } from "@repo/contracts/http/preferences";
import type { Side } from "@repo/contracts/socket/game";
import { HUB_BOT_STEPS, nearestLadderStep, type HubBotStep } from "@repo/game-core/matchmaking/fallback";
import { presetPool, presetSeconds, TC_PRESET_KEYS, type RatingPool, type TcPreset } from "@repo/game-core/rules/timeClass";

export const HUB_TABS = ["legend", "bot", "friend", "online"] as const;
export type HubTab = (typeof HUB_TABS)[number];
export const HUB_COLORS = ["white", "random", "black"] as const;
export type HubColor = (typeof HUB_COLORS)[number];
export type FriendStart = "start" | "legend";
export type OnlinePos = "legend" | "start";
export { HUB_BOT_STEPS, type HubBotStep, type TcPreset };

export const DEFAULT_TAB: HubTab = "online";
export const DEFAULT_TC: TcPreset = "5+3";
export const DEFAULT_STRENGTH: HubBotStep = 1200;
export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** `/^@?[A-Za-z0-9_]{3,20}$/`, lower-cased, without the `@` (R31). Anything else is dropped silently. */
const OPPONENT_RE = /^@?([A-Za-z0-9_]{3,20})$/;
/** P9 `PositionSlug` (covers today's cuid refs and P8's kebab slugs). */
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

/** Choices that override `prefs.play`: from the URL, then every option the member changes in this tab. */
export type HubOverrides = {
  tab?: HubTab;
  position?: string;
  tc?: TcPreset;
  /** Per tab: the URL's `color` belongs to the tab the URL opened. */
  colors?: Partial<Record<HubTab, HubColor>>;
  strength?: HubBotStep;
  from?: FriendStart;
  rated?: boolean;
  pos?: OnlinePos;
  opponent?: string;
};

/** The params as the URL carries them (the raw values, before validation). */
export type RawParams = Record<string, string | string[] | undefined> | URLSearchParams;

const one = (params: RawParams, key: string): string | undefined => {
  if (params instanceof URLSearchParams) return params.get(key) ?? undefined;
  const v = params[key];
  return Array.isArray(v) ? v[0] : v;
};

const isTab = (v: unknown): v is HubTab => typeof v === "string" && (HUB_TABS as readonly string[]).includes(v);
const isColor = (v: unknown): v is HubColor => typeof v === "string" && (HUB_COLORS as readonly string[]).includes(v);
const isPreset = (v: unknown): v is TcPreset => typeof v === "string" && (TC_PRESET_KEYS as readonly string[]).includes(v);
const isStep = (v: unknown): v is HubBotStep => typeof v === "number" && (HUB_BOT_STEPS as readonly number[]).includes(v);

/**
 * A time-control param: "5+3", "5%2B3" decoded, or a hand-typed `?tc=5+3` that a query string decodes to "5 3".
 * Unknown values → null (the default applies, no error).
 */
export function parseTc(raw: string | null | undefined): TcPreset | null {
  if (!raw) return null;
  const v = raw.trim().replace(/\s+/g, "+");
  return isPreset(v) ? v : null;
}

/** The opponent hint, sanitised: "martin_k" for "@Martin_K"; null for anything that fails the pattern. */
export function parseOpponent(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = OPPONENT_RE.exec(raw.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/** The validated URL params. A `color` is kept aside until the tab it belongs to is known (`initialOverrides`). */
export function parseHubParams(params: RawParams): HubOverrides & { color?: HubColor } {
  const out: HubOverrides & { color?: HubColor } = {};
  const tab = one(params, "tab");
  if (isTab(tab)) out.tab = tab;
  const opponent = parseOpponent(one(params, "opponent"));
  if (opponent) {
    out.opponent = opponent;
    out.tab ??= "friend";
  }
  const position = one(params, "position");
  if (position && SLUG_RE.test(position)) out.position = position;
  const tc = parseTc(one(params, "tc"));
  if (tc) out.tc = tc;
  const color = one(params, "color");
  if (isColor(color)) out.color = color;
  const strength = Number(one(params, "strength"));
  if (isStep(strength)) out.strength = strength;
  const from = one(params, "from");
  if (from === "start" || from === "legend") out.from = from;
  const rated = one(params, "rated");
  if (rated === "1" || rated === "0") out.rated = rated === "1";
  const pos = one(params, "pos");
  if (pos === "legend" || pos === "start") out.pos = pos;
  return out;
}

/** A practice position as the hub needs it (a subset of the P8 `PositionCard`). */
export type HubPosition = { slug: string; fen: string; heroSide: Side };

/** What the server knows that the selection depends on. */
export type HubContext = {
  /** The Legend list in practice order (may be empty: no legend positions yet). */
  positions: readonly HubPosition[];
  /** `online-legend-pool` is on AND the pool has ≥ 3 positions. */
  legendPoolOn: boolean;
  /** The viewer's Blitz rating when one is known (a stored or seeded row; not the 1500 default). */
  blitzRating: number | null;
};

/** Everything the hub renders and its CTA sends. */
export type HubSelection = {
  tab: HubTab;
  /** The selected practice position (Legend tab, Friend from a legend); null when there are none. */
  position: HubPosition | null;
  tc: TcPreset;
  pool: RatingPool;
  /** The current tab's colour. */
  color: HubColor;
  strength: HubBotStep;
  friendStart: FriendStart;
  friendRated: boolean;
  onlinePos: OnlinePos;
  opponent: string | null;
};

const colorOfSide = (side: Side): HubColor => (side === "w" ? "white" : "black");

/**
 * Each tab's colour default (owner decision D10): Legend the hero side; Bot and Friend White. Online is always Random
 * (fix-r25, owner 2026-12-31: the Online tab has no colour picker; a stored `colorOnline` is no longer read).
 */
export function defaultColor(tab: HubTab, prefs: PlayPrefs, position: HubPosition | null): HubColor {
  switch (tab) {
    case "legend":
      return position ? colorOfSide(position.heroSide) : "white";
    case "bot":
      return prefs.colorBot ?? "white";
    case "friend":
      return "white";
    case "online":
      return "random";
  }
}

/** The selection: overrides → `prefs.play` → constants, constrained by the context. */
export function resolveSelection(over: HubOverrides, prefs: PlayPrefs, ctx: HubContext): HubSelection {
  const tab = over.tab ?? prefs.lastTab ?? DEFAULT_TAB;
  const position = ctx.positions.find((p) => p.slug === over.position) ?? ctx.positions[0] ?? null;
  const tc = over.tc ?? prefs.tc ?? DEFAULT_TC;
  const strength = over.strength ?? prefs.botStrength ?? (ctx.blitzRating !== null ? nearestLadderStep(ctx.blitzRating) : DEFAULT_STRENGTH);
  const wantFrom = over.from ?? prefs.friendStart ?? "start";
  const friendStart: FriendStart = wantFrom === "legend" && position ? "legend" : "start";
  const onlinePos: OnlinePos = ctx.legendPoolOn ? (over.pos ?? prefs.onlinePosition ?? "legend") : "start";
  return {
    tab,
    position,
    tc,
    pool: presetPool(tc),
    // Online is always a random colour: a `color=` in the URL (an old link) does not change it.
    color: tab === "online" ? "random" : (over.colors?.[tab] ?? defaultColor(tab, prefs, position)),
    strength,
    friendStart,
    friendRated: over.rated ?? prefs.friendRated ?? true,
    onlinePos,
    opponent: over.opponent ?? null,
  };
}

/** The first overrides of a page view: the URL's, with its `color` attached to the tab the page opens on. */
export function initialOverrides(params: RawParams, prefs: PlayPrefs): HubOverrides {
  const { color, ...over } = parseHubParams(params);
  if (color) over.colors = { [over.tab ?? prefs.lastTab ?? DEFAULT_TAB]: color };
  return over;
}

/** One option change. */
export type HubChange =
  | { key: "tab"; value: HubTab }
  | { key: "position"; value: string }
  | { key: "tc"; value: TcPreset }
  | { key: "color"; value: HubColor }
  | { key: "strength"; value: HubBotStep }
  | { key: "from"; value: FriendStart }
  | { key: "rated"; value: boolean }
  | { key: "pos"; value: OnlinePos };

/** The overrides after a change (`tab` is the tab the change happened on). */
export function applyChange(over: HubOverrides, tab: HubTab, change: HubChange): HubOverrides {
  switch (change.key) {
    case "color":
      return { ...over, colors: { ...over.colors, [tab]: change.value } };
    case "tab":
      return { ...over, tab: change.value };
    default:
      return { ...over, [change.key]: change.value };
  }
}

/**
 * The `prefs.play` leaf a change is remembered in, or null (the position, Legend and Friend colours and the opponent
 * hint are never persisted).
 */
export function prefsPatchOf(tab: HubTab, change: HubChange): PlayPrefsPatch | null {
  switch (change.key) {
    case "tab":
      return { lastTab: change.value };
    case "tc":
      return { tc: change.value };
    case "strength":
      return { botStrength: change.value };
    case "from":
      return { friendStart: change.value };
    case "rated":
      return { friendRated: change.value };
    case "pos":
      return { onlinePosition: change.value };
    case "color":
      return tab === "bot" ? { colorBot: change.value } : null;
    case "position":
      return null;
  }
}

/**
 * The query string for the overrides (fixed key order; `color` is the shown tab's, never the Online tab's, which has
 * no colour choice; `opponent` only while the Friend tab can use it). "" when nothing is chosen. `URLSearchParams` writes `5+3` as `5%2B3`.
 */
export function hubSearch(over: HubOverrides, tab: HubTab): string {
  const q = new URLSearchParams();
  if (over.tab) q.set("tab", over.tab);
  if (over.position) q.set("position", over.position);
  if (over.tc) q.set("tc", over.tc);
  const color = tab === "online" ? undefined : over.colors?.[tab];
  if (color) q.set("color", color);
  if (over.strength) q.set("strength", String(over.strength));
  if (over.from) q.set("from", over.from);
  if (over.rated !== undefined) q.set("rated", over.rated ? "1" : "0");
  if (over.pos) q.set("pos", over.pos);
  if (over.opponent) q.set("opponent", over.opponent);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** "w" | "b" | "random" for the APIs that take a side. */
export function sideChoice(color: HubColor): Side | "random" {
  return color === "white" ? "w" : color === "black" ? "b" : "random";
}

/** The side the preview board shows from (a random colour previews from White). */
export function previewSide(color: HubColor): Side {
  return color === "black" ? "b" : "w";
}

/** Friend from a legend position is rated only when that position is balanced (in `LEGEND_POOL`, §8.5). */
export function friendRatedEligible(sel: Pick<HubSelection, "friendStart" | "position">, ratedSlugs: ReadonlySet<string>): boolean {
  if (sel.friendStart === "start") return true;
  return sel.position !== null && ratedSlugs.has(sel.position.slug);
}

/** POST /api/games for the Bot tab (P2 PLAY-1): the standard start, the slider's strength, the chosen clock. */
export function botGameBody(sel: Pick<HubSelection, "color" | "strength" | "tc">): GameCreateInput {
  return { mode: "BOT", start: { kind: "initial" }, color: sideChoice(sel.color), botElo: sel.strength, tc: presetSeconds(sel.tc), reason: "new" };
}

/** POST /api/challenges for the Friend tab (CHL-1). `rated` is what the member asked for; the server downgrades it. */
export function challengeBody(sel: Pick<HubSelection, "friendStart" | "position" | "tc" | "color" | "friendRated">, ratedSlugs: ReadonlySet<string>): ChallengeCreateInput {
  const rated = sel.friendRated && friendRatedEligible(sel, ratedSlugs);
  if (sel.friendStart === "legend" && sel.position) {
    return { startFrom: "legend", positionSlug: sel.position.slug, tc: sel.tc, color: sel.color, rated };
  }
  return { startFrom: "start", tc: sel.tc, color: sel.color, rated };
}

/** The Online CTA's target (`/play/online` parses the same keys with `parseTc`). No colour: Online is always random. */
export function onlineHref(sel: Pick<HubSelection, "tc" | "onlinePos">): string {
  const q = new URLSearchParams({ tc: sel.tc, pos: sel.onlinePos });
  return `/play/online?${q.toString()}`;
}

/** The share page after a challenge was created (`?to=` repeats the opponent hint). */
export function friendSharePath(code: string, opponent: string | null): string {
  return `/play/friend/${encodeURIComponent(code)}${opponent ? `?to=${encodeURIComponent(opponent)}` : ""}`;
}

/** The time-control fieldset's group label ("Blitz"). */
export function poolWord(pool: RatingPool): "Bullet" | "Blitz" | "Rapid" {
  return pool === "BULLET" ? "Bullet" : pool === "BLITZ" ? "Blitz" : "Rapid";
}

/** The hub's 9 chips, grouped as the fieldset shows them. */
export const TC_CHIPS: readonly TcPreset[] = TC_PRESET_KEYS;

/** A tab from a key `1`–`4`. */
export function tabOfDigit(digit: number): HubTab | null {
  return HUB_TABS[digit - 1] ?? null;
}

/**
 * The pool of the time control the hub shows (fix-r2, staging 2026-12-04 m15): on the Legend tab with P8's practice
 * route a position is played at its own clock, so its pool; otherwise the selected preset's. The own bar's rating chip
 * reads this pool (lib/games/displayed-rating.ts, the one rating rule).
 */
export function shownRatingPool(sel: Pick<HubSelection, "tab" | "pool" | "position">, positions: readonly { slug: string; tc: TcPreset | null }[], legendPractice: boolean): RatingPool {
  if (sel.tab !== "legend" || !legendPractice || !sel.position) return sel.pool;
  const tc = positions.find((p) => p.slug === sel.position!.slug)?.tc;
  return tc ? presetPool(tc) : sel.pool;
}

