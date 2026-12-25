// The profile screen's pure rules (phase-10 plan §4.1-§4.3, §5.2): URL state (tab, pool, Games filters), the header
// meta line, labels, the game-row targets and the h2h line. No React, no zod (AP-12): types only from the contracts.
import type { GameRowDTO } from "@repo/contracts/http/games";
import type { PlayerPublic, PlayerViewer, Pool } from "@repo/contracts/http/players";
import type { PlayerGamesFilter } from "@/lib/api/keys/account";
import { publicOrigin } from "@/lib/public-origin";

export const PROFILE_TABS = ["overview", "games", "stats", "milestones"] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];
export const POOL_ORDER: readonly Pool[] = ["bullet", "blitz", "rapid", "classical", "daily"];
/** The Segmented pools on the Overview and Stats (designed: Bullet / Blitz / Rapid). */
export const SEGMENT_POOLS: readonly Pool[] = ["bullet", "blitz", "rapid"];
export const GAME_SOURCES = ["replay", "chesscom", "lichess"] as const;
export type GameSource = (typeof GAME_SOURCES)[number];
export const RESULTS = ["win", "loss", "draw"] as const;

export type ProfileMode = "own" | "other" | "guest";

type Search = Readonly<Record<string, string | string[] | undefined>> | URLSearchParams;

function first(sp: Search, key: string): string | undefined {
  if (sp instanceof URLSearchParams) return sp.get(key) ?? undefined;
  const v = sp[key];
  return Array.isArray(v) ? v[0] : v;
}

export function tabOf(sp: Search): ProfileTab {
  const t = first(sp, "tab");
  return (PROFILE_TABS as readonly string[]).includes(t ?? "") ? (t as ProfileTab) : "overview";
}

export function poolOf(sp: Search, fallback: Pool): Pool {
  const p = first(sp, "pool");
  return (POOL_ORDER as readonly string[]).includes(p ?? "") ? (p as Pool) : fallback;
}

/** The Games tab filter in the URL (`result`, `src`, `legend=1`, `q`); `src` only on the own tab. */
export function gamesFilterOf(sp: Search, own: boolean): PlayerGamesFilter {
  const out: PlayerGamesFilter = {};
  const result = first(sp, "result");
  if ((RESULTS as readonly string[]).includes(result ?? "")) out.result = result as PlayerGamesFilter["result"];
  const src = (first(sp, "src") ?? "")
    .split(",")
    .filter((s): s is GameSource => (GAME_SOURCES as readonly string[]).includes(s));
  if (own && src.length > 0 && src.length < GAME_SOURCES.length) out.src = [...new Set(src)].sort().join(",");
  if (first(sp, "legend") === "1") out.legend = true;
  const q = (first(sp, "q") ?? "").trim();
  if (q.length >= 2) out.q = q.slice(0, 40);
  return out;
}

/** Writes the tab, pool and filter back into a search string (empty values dropped, other params kept). */
export function profileSearch(base: URLSearchParams, next: { tab?: ProfileTab; pool?: Pool | null; filter?: PlayerGamesFilter }): string {
  const sp = new URLSearchParams(base);
  if (next.tab !== undefined) {
    if (next.tab === "overview") sp.delete("tab");
    else sp.set("tab", next.tab);
  }
  if (next.pool !== undefined) {
    if (next.pool === null) sp.delete("pool");
    else sp.set("pool", next.pool);
  }
  if (next.filter !== undefined) {
    for (const k of ["result", "src", "legend", "q"]) sp.delete(k);
    const f = next.filter;
    if (f.result) sp.set("result", f.result);
    if (f.src) sp.set("src", f.src);
    if (f.legend) sp.set("legend", "1");
    if (f.q) sp.set("q", f.q);
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/** Number of active filter dimensions (the "Filter n" badge; the search box is not a dimension). */
export function activeFilters(f: PlayerGamesFilter): number {
  return (f.result ? 1 : 0) + (f.src ? 1 : 0) + (f.legend ? 1 : 0);
}

export const POOL_LABEL: Record<Pool, string> = { bullet: "Bullet", blitz: "Blitz", rapid: "Rapid", classical: "Classical", daily: "Daily" };

/** "1184" or "1184?" (provisional). */
export function ratingText(rating: number, provisional: boolean): string {
  return `${rating}${provisional ? "?" : ""}`;
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "JOINED AUG 2024 · 412 GAMES · BLITZ 1184" (upper case comes from the CSS label rule; the text is already upper). */
export function metaLine(body: PlayerPublic, mode: ProfileMode = "other"): string {
  const joined = new Date(body.player.joinedAt);
  const parts = [`JOINED ${MONTHS[joined.getUTCMonth()]} ${joined.getUTCFullYear()}`];
  if (body.player.gamesTotal !== null) parts.push(gamesPart(body, mode));
  const h = headlinePart(body);
  if (h) parts.push(h);
  return parts.join(" · ");
}

/**
 * "412 GAMES". fix-r9 item 7 (staging c2ef30cd: C's own profile said 69 games while My games said "Replay Chess 61"):
 * the own profile counts every source (imported Chess.com and Lichess games too), another player's profile only the
 * Replay games, and My games splits the sources. With linked accounts the own count says it includes imports.
 */
function gamesPart(body: PlayerPublic, mode: ProfileMode): string {
  const n = body.player.gamesTotal ?? 0;
  const word = n === 1 ? "GAME" : "GAMES";
  // fix-r10 item 2: "INCL. IMPORTED" only when imported games are in the count (a linked account with nothing imported
  // yet, or an unlinked account whose games stayed, decided it before). A body without the field keeps the linked rule.
  const imported = body.player.gamesImported;
  const incl = mode === "own" && (imported === undefined ? body.player.linked.length > 0 : (imported ?? 0) > 0);
  return incl ? `${n.toLocaleString("en-US")} ${word} INCL. IMPORTED` : `${n.toLocaleString("en-US")} ${word}`;
}

/** "BLITZ 1184?" with the provisional mark when the pool's rating is provisional (both header lines use it). */
function headlinePart(body: PlayerPublic): string | null {
  const h = body.player.headline;
  if (!h) return null;
  const pool = (Object.keys(POOL_LABEL) as Pool[]).find((p) => POOL_LABEL[p] === h.label);
  const provisional = pool ? (body.player.ratings[pool]?.provisional ?? false) : false;
  return `${h.label.toUpperCase()} ${ratingText(h.rating, provisional)}`;
}

/** The phone header's line: "BLITZ 1184 · 412 GAMES · CHESS.COM" (provisional mark as on desktop: verify-1 UI 13). */
export function compactMetaLine(body: PlayerPublic, mode: ProfileMode = "other"): string {
  const parts: string[] = [];
  const h = headlinePart(body);
  if (h) parts.push(h);
  if (body.player.gamesTotal !== null) parts.push(gamesPart(body, mode));
  if (body.player.linked[0]) parts.push(body.player.linked[0].provider === "chesscom" ? "CHESS.COM" : "LICHESS");
  return parts.join(" · ");
}

export const PROVIDER_LABEL = { chesscom: "Chess.com", lichess: "Lichess" } as const;

/** Where a game row opens: the review when the viewer played it (own page), else the finished game (§4.2, Q4). */
export function gameHref(row: Pick<GameRowDTO, "ref">, mode: ProfileMode): string {
  if (mode === "guest") return `/sign-in?redirect_url=${encodeURIComponent(`/game/${row.ref}`)}`;
  return mode === "own" ? `/review/${row.ref}` : `/game/${row.ref}`;
}

export const RESULT_WORD = { win: "WIN", loss: "LOSS", draw: "DRAW" } as const;

/** "3 Wins 1 Draw 2 Losses". */
export function h2hLine(h: NonNullable<PlayerViewer["h2h"]>): string {
  const w = `${h.w} ${h.w === 1 ? "Win" : "Wins"}`;
  const d = `${h.d} ${h.d === 1 ? "Draw" : "Draws"}`;
  const l = `${h.l} ${h.l === 1 ? "Loss" : "Losses"}`;
  return `${w} ${d} ${l}`;
}

/** The public profile link (`<public origin>/@u`, copy notes §4.0; fix-r22: lib/public-origin). */
export function profileLink(username: string, origin = publicOrigin()): string {
  return `${origin}/@${username}`;
}

/** Challenge → P9's friend-link flow addressed to the player (D18). */
export function challengeHref(username: string): string {
  return `/play?tab=friend&opponent=${encodeURIComponent(username)}`;
}

/** A rating series as SVG points in a w × h box (y grows downward), with the peak's index. */
/**
 * Points at the same instant (a rating's starting value and the first game's, written together) are one point: the
 * later value. Two of them drew a vertical drop at the chart's left edge and gave the table two rows with one key
 * (verify-1 P13 UI F8). The series is chronological.
 */
export function distinctInstants(points: readonly [number, number][]): [number, number][] {
  return points.filter((p, i) => i === points.length - 1 || points[i + 1]![0] !== p[0]);
}

export function chartPoints(input: readonly [number, number][], w: number, h: number, pad = 8): { d: string; peak: { x: number; y: number } | null; xs: number[]; ys: number[] } {
  const points = distinctInstants(input);
  if (points.length === 0) return { d: "", peak: null, xs: [], ys: [] };
  const ts = points.map((p) => p[0]);
  const rs = points.map((p) => p[1]);
  const t0 = Math.min(...ts);
  const t1 = Math.max(...ts);
  const r0 = Math.min(...rs);
  const r1 = Math.max(...rs);
  const sx = (t: number) => (t1 === t0 ? w / 2 : pad + ((t - t0) / (t1 - t0)) * (w - 2 * pad));
  const sy = (r: number) => (r1 === r0 ? h / 2 : pad + (1 - (r - r0) / (r1 - r0)) * (h - 2 * pad));
  const xs = ts.map(sx);
  const ys = rs.map(sy);
  const d = xs.map((x, i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${ys[i]!.toFixed(1)}`).join(" ");
  let pi = 0;
  rs.forEach((r, i) => {
    if (r >= rs[pi]!) pi = i;
  });
  return { d, peak: { x: xs[pi]!, y: ys[pi]! }, xs, ys };
}

/** "+38" / "−12" / "±0" (typographic minus). */
export function signed(n: number | null): string {
  if (n === null) return "—";
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${Math.abs(n)}`;
  return "±0";
}

/** The first characters of a missing handle to look players up with (not-found suggestions). */
export function suggestionQuery(missing: string): string {
  const clean = missing.replace(/^@/, "").trim();
  return clean.slice(0, Math.max(2, Math.min(clean.length, 4)));
}

/** The handle a not-found profile URL names. */
export function missingHandleOf(pathname: string | null): string {
  const m = /^\/(?:@|u\/|p\/)([^/?#]+)/.exec(pathname ?? "");
  try {
    return m ? decodeURIComponent(m[1]!).slice(0, 40) : "";
  } catch {
    return "";
  }
}
