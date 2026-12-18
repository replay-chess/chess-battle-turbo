// Search (phase-11 plan §7.3 A1/A1m, §8.10, D16; contracts CT http/search): one ranking for the public 404 search,
// the signed-out palette and the member's palette / in-shell 404.
//
//   searchCatalog(q, { member })   the route handlers' entry point (app/api/search, app/api/me/search)
//   searchCatalogWith(q, opts, deps) the same over injected loaders (unit tests: lib/data/search.test.ts)
//
// Sources, by type (each only when the type is asked for and allowed):
//   page, help   the static index in memory: the nine pages (lib/search/page-index.ts) and the help center's 31
//                answers (content/help.ts), built once per server instance
//   legend       getLegendCards()         P8's cached loader (today: the P11 catalogue adapter), filtered in memory
//   position     listPracticePositions()  the same, the featured practice set (≤ 30)
//   opening      searchOpenings(q)        P8 §8.9 scoring over the cached opening volumes, re-scored on the title
//   game         searchMyGames()          the member's finished games by opponent name: one statement (member path only)
// With warm loaders the public path runs 0 statements (the catalogue volumes are Data Cache entries); `game` is never
// read on the public path, whatever the caller passes.
//
// Ranking (§8.10): 3 title prefix, 2 word prefix, 1 substring; ties by type order (page, legend, position, opening,
// help, game) then title; the list is interleaved so at most 2 of one type lead, then cut to `limit`.
//
// The catalogue binding and Prisma are imported lazily (server-only modules), so this file loads in plain Node tests.
import type { SearchResult, SearchType } from "@repo/contracts/http/search";
import { SEARCH_TYPES } from "@repo/contracts/http/search";
import { STATIC_PAGES, helpEntriesFrom, matchScore, searchStaticEntries, type StaticEntry } from "@/lib/search/page-index";
import { legendOpponentName } from "@/lib/games/legend-opponent";

/** What the ranking reads from the catalogue (P8 DTO shapes, the fields search uses). */
export type LegendHit = { slug: string; ref: string; name: string; years: string; style: string | null };
export type PositionHit = { slug: string; ref: string; white: string; black: string; event: string | null; year: number | null; fen: string };
export type OpeningHit = { slug: string; ref: string; eco: string; name: string; line: string; placement: string; sideToMove: "w" | "b" };
export type GameHit = {
  ref: string;
  opponentName: string;
  result: "WIN" | "LOSS" | "DRAW";
  endedAt: Date;
  /** fix-r6: what names a legend game by the legend (legendOpponentName) and tells identical rows apart. */
  mode?: string | null;
  color?: "w" | "b" | null;
  positionTitle?: string | null;
  opponentRating?: number | null;
  plies?: number | null;
};

export type SearchDeps = {
  legends: () => Promise<readonly LegendHit[]>;
  positions: () => Promise<readonly PositionHit[]>;
  openings: (q: string) => Promise<readonly OpeningHit[]>;
  myGames: (userId: bigint, q: string, limit: number) => Promise<readonly GameHit[]>;
  href: { legend: (l: LegendHit) => string; position: (p: PositionHit) => string; opening: (o: OpeningHit) => string };
  staticEntries?: readonly StaticEntry[];
};

export type SearchInput = { q: string; types?: readonly SearchType[]; limit: number };

/** Type order for ties (plan §8.10). */
export const TYPE_ORDER: Record<SearchType, number> = { page: 0, legend: 1, position: 2, opening: 3, help: 4, game: 5 };
/** At most this many of one type lead the interleaved list. */
export const LEAD_PER_TYPE = 2;

/** The types a caller may get: `game` only with a member; an explicit list narrows the default. */
export function allowedTypes(requested: readonly SearchType[] | undefined, member: boolean): Set<SearchType> {
  const base = SEARCH_TYPES.filter((t) => t !== "game" || member);
  return new Set(requested ? base.filter((t) => requested.includes(t)) : base);
}

/** `order`: the source's own rank within its type (the openings' catalogue score), for ties inside one type. */
type Ranked = SearchResult & { score: number; order?: number };

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * "Won · 12 Nov 2026": the day in the member's own time zone (the archive's and Home's, `archiveTimeZone`; verify-2
 * correctness 7), so the palette names the same day as the archive row it links to. Result from the member's side.
 */
export function gameSubtitle(g: Pick<GameHit, "result" | "endedAt">, timeZone = "UTC"): string {
  const word = g.result === "WIN" ? "Won" : g.result === "LOSS" ? "Lost" : "Drawn";
  const day = g.endedAt.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone });
  return `${word} · ${day}`;
}

function staticResults(q: string, types: Set<SearchType>, entries: readonly StaticEntry[] | undefined): Ranked[] {
  return searchStaticEntries(q, entries)
    .filter((e) => types.has(e.type))
    .map((e) => ({ type: e.type, ref: e.id, title: e.title, subtitle: e.subtitle, href: e.href, score: e.score }));
}

/**
 * A query that is a whole word of a person's name ("anderssen", "paul morphy") names that person: it scores as a title
 * match, so the legend leads the openings that merely contain the name ("Anderssen Opening", title prefix 3) on the
 * type order (fix-r5 F11, staging 2026-12-16: the Legend row ranked below two Opening rows).
 */
export function namesPerson(q: string, name: string): boolean {
  const words = name.toLowerCase().split(/[\s\-–—.,'’]+/).filter(Boolean);
  const asked = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return asked.length > 0 && asked.every((w) => words.includes(w));
}

export function filterLegends(q: string, legends: readonly LegendHit[], href: SearchDeps["href"]["legend"]): Ranked[] {
  const out: Ranked[] = [];
  for (const l of legends) {
    const score = namesPerson(q, l.name) ? 3 : matchScore(q, l.name, l.style ?? "");
    if (!score) continue;
    const subtitle = ["Legend", l.years].filter(Boolean).join(" · ");
    out.push({ type: "legend", ref: cut(l.slug, 80), title: cut(l.name, 120), subtitle: cut(subtitle, 160), href: href(l), score });
  }
  return out;
}

export function filterPositions(q: string, positions: readonly PositionHit[], href: SearchDeps["href"]["position"]): Ranked[] {
  const out: Ranked[] = [];
  for (const p of positions) {
    const title = `${p.white} vs ${p.black}`;
    const where = [p.event, p.year ? String(p.year) : null].filter(Boolean).join(" ");
    const score = matchScore(q, title, where);
    if (!score) continue;
    const subtitle = where ? `Legend position · ${where}` : "Legend position";
    out.push({ type: "position", ref: cut(p.slug, 80), title: cut(title, 120), subtitle: cut(subtitle, 160), href: href(p), fen: p.fen.slice(0, 100), score });
  }
  return out;
}

/**
 * Openings arrive pre-ranked (P8 §8.9); re-scored on the title, and an ECO or moves hit keeps at least 1. The catalogue
 * names several positions alike (three "Ruy Lopez: Morphy Defense" rows: C70 and two C78 move orders): a search row
 * shows the name, so only the best-ranked opening of each name is kept (staging 2026-12-03 m18, the palette listed the
 * name twice). The others stay one click away on that opening's family page.
 */
export function openingResults(q: string, openings: readonly OpeningHit[], href: SearchDeps["href"]["opening"]): Ranked[] {
  const names = new Set<string>();
  const unique = openings.filter((o) => {
    const key = o.name.trim().toLowerCase();
    if (names.has(key)) return false;
    names.add(key);
    return true;
  });
  return unique.map((o, i) => ({
    order: i,
    type: "opening" as const,
    ref: cut(o.slug, 80),
    title: cut(o.name, 120),
    subtitle: cut(`${o.eco} · ${o.line}`, 160),
    href: href(o),
    fen: `${o.placement} ${o.sideToMove} - - 0 1`.slice(0, 100),
    score: Math.max(1, matchScore(q, o.name)),
  }));
}

/**
 * The row's opponent: a legend game names the legend the engine played, with the engine's strength ("vs Topalov
 * (2200)", as the archive and Home do: fix-r6, staging 6065f6db m7, member B saw "vs Engine 2200").
 */
export function gameTitle(g: GameHit): string {
  const name = g.mode === "LEGEND_BOT" ? legendOpponentName({ mode: g.mode, positionTitle: g.positionTitle ?? null, color: g.color ?? null, opponentName: g.opponentName }) : g.opponentName;
  // fix-r11 item 4 (staging 380c3cda: legend rows read "(2200)", engine rows no rating): one rule for every row, the
  // opponent's rating in brackets unless the name already says it ("vs Engine 800", not "vs Engine 800 (800)").
  const rating = g.opponentRating ?? null;
  return rating && !new RegExp(`\\b${rating}\\b`).test(name) ? `vs ${name} (${rating})` : `vs ${name}`;
}

/** "16 Dec 2026, 09:14" (or "…, 09:14:05" with `seconds`) in the member's zone: what tells two games of one day apart. */
function dayAndTime(d: Date, timeZone: string, seconds = false): string {
  const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hourCycle: "h23", timeZone });
  return `${day}, ${time}`;
}

/** "1 move", "12 moves" (fix-r7: the palette read "1 moves"). */
export function movesLabel(plies: number): string {
  const n = Math.ceil(plies / 2);
  return `${n} ${n === 1 ? "move" : "moves"}`;
}

/**
 * The member's games, scored on the opponent's name (the SQL already matched it, so at least 1). Rows that would read
 * alike (fix-r6, staging 6065f6db m7: four "vs Engine 400 · Lost · 16 Dec 2026") carry the time, then the move count.
 * fix-r7 (staging run 9: "16 Dec 2026, 14:36 · 2 moves" still twice): then the seconds, then the member's colour, and
 * as a last resort the game's short reference, until no two rows read the same.
 */
export function gameResults(q: string, games: readonly GameHit[], timeZone = "UTC"): Ranked[] {
  const rows = games.map((g) => ({ g, title: cut(gameTitle(g), 120), subtitle: gameSubtitle(g, timeZone), seconds: false }));
  const key = (r: (typeof rows)[number]) => `${r.title}|${r.subtitle}`;
  /**
   * Applies `step` to every row that still reads like another one; with `wholeTitle`, to every row of such a title.
   * fix-r10 item 3 (staging e3085453: eight "vs Brunswick & Isouard (2200)" rows, the newest without the move count the
   * others had): the time and the move count go on all rows of one opponent, so they show the same details; the last
   * resorts (seconds, colour, ref) stay on the rows that need them.
   */
  const refine = (step: (r: (typeof rows)[number]) => void, wholeTitle = false) => {
    const n = new Map<string, number>();
    for (const r of rows) n.set(key(r), (n.get(key(r)) ?? 0) + 1);
    const titles = new Set(rows.filter((r) => (n.get(key(r)) ?? 0) >= 2).map((r) => r.title));
    for (const r of rows) if ((n.get(key(r)) ?? 0) >= 2 || (wholeTitle && titles.has(r.title))) step(r);
  };
  const word = (g: GameHit) => (g.result === "WIN" ? "Won" : g.result === "LOSS" ? "Lost" : "Drawn");
  const compose = (r: (typeof rows)[number], extra: string[]) => `${word(r.g)} · ${dayAndTime(r.g.endedAt, timeZone, r.seconds)}${extra.map((e) => ` · ${e}`).join("")}`;
  const extras = new Map<(typeof rows)[number], string[]>();
  const add = (r: (typeof rows)[number], e: string | null) => {
    const list = extras.get(r) ?? [];
    if (e) list.push(e);
    extras.set(r, list);
    r.subtitle = compose(r, list);
  };
  refine((r) => add(r, null), true); // the time
  refine((r) => add(r, r.g.plies ? movesLabel(r.g.plies) : null), true); // the move count
  refine((r) => {
    r.seconds = true; // the seconds
    add(r, null);
  });
  refine((r) => add(r, r.g.color === "w" ? "as White" : r.g.color === "b" ? "as Black" : null)); // the colour
  refine((r) => add(r, `#${r.g.ref.slice(-4)}`)); // never two rows alike
  return rows.map(({ g, title, subtitle }) => ({
    type: "game" as const,
    ref: cut(g.ref, 80),
    title,
    subtitle: cut(subtitle, 160),
    href: `/review/${encodeURIComponent(g.ref)}`,
    score: Math.max(1, matchScore(q, title.slice(3))),
  }));
}

/** Sorts by score, type order and title, then lets at most LEAD_PER_TYPE of a type lead; cuts to `limit`. */
export function rank(lists: readonly Ranked[][], limit: number): SearchResult[] {
  const all = lists
    .flat()
    .sort((a, b) => b.score - a.score || TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title));
  const seen = new Map<SearchType, number>();
  const lead: Ranked[] = [];
  const rest: Ranked[] = [];
  for (const r of all) {
    const n = seen.get(r.type) ?? 0;
    if (n < LEAD_PER_TYPE) {
      lead.push(r);
      seen.set(r.type, n + 1);
    } else rest.push(r);
  }
  return [...lead, ...rest].slice(0, limit).map(({ score: _score, order: _order, ...r }) => {
    void _score;
    void _order;
    return r;
  });
}

/** The search over injected sources (the ranking is pure; only `deps` touch data). */
export async function searchCatalogWith(
  input: SearchInput,
  opts: { memberId: bigint | null; timeZone?: string },
  deps: SearchDeps,
): Promise<SearchResult[]> {
  const member = opts.memberId !== null;
  const types = allowedTypes(input.types, member);
  const q = input.q;
  const [legends, positions, openings, games] = await Promise.all([
    types.has("legend") ? deps.legends() : [],
    types.has("position") ? deps.positions() : [],
    types.has("opening") ? deps.openings(q) : [],
    types.has("game") && opts.memberId !== null ? deps.myGames(opts.memberId, q, input.limit) : [],
  ]);
  return rank(
    [
      staticResults(q, types, deps.staticEntries),
      filterLegends(q, legends, deps.href.legend),
      filterPositions(q, positions, deps.href.position),
      openingResults(q, openings, deps.href.opening),
      gameResults(q, games, opts.timeZone),
    ],
    input.limit,
  );
}

// ── The real sources ──────────────────────────────────────────────────────────────────────────────────────────────

/** `\`, `%` and `_` escaped for ILIKE … ESCAPE '\'. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * The member's finished games whose opponent name contains `q` (case-insensitive), newest first: one statement over
 * game_players_userId_endedAt_gameId_idx (P2) plus the games PK (plan §6.3 row `GET /api/me/search`). Finished means
 * won, lost or drawn (the archive's and Home's FINISHED, FIX-1): an aborted game is in no list, so search never shows it.
 */
export async function searchMyGames(userId: bigint, q: string, limit: number): Promise<GameHit[]> {
  const [{ prisma }, { rawDb }] = await Promise.all([import("@/lib/prisma"), import("@/lib/games/snapshot.server")]);
  const rows = await rawDb(prisma).$queryRaw<
    { ref: string; opponentName: string; result: GameHit["result"]; endedAt: Date; mode: string; color: "w" | "b"; positionTitle: string | null; opponentRating: number | null; plies: number | null }[]
  >(await myGamesSql(userId, q, limit));
  return rows.map((r) => ({ ...r, endedAt: new Date(r.endedAt) }));
}

/** The statement of searchMyGames (also planned by scripts/explain-hot-queries.ts, the P11 rows). */
export async function myGamesSql(userId: bigint, q: string, limit: number) {
  const [{ Prisma }, { FINISHED }] = await Promise.all([import("@repo/db"), import("@/lib/services/analysis/archive-sql")]);
  return Prisma.sql`
    SELECT g."referenceId" AS ref, gp."opponentName", gp.result::text AS result, gp."endedAt",
           gp.mode::text AS mode, gp.color, g.meta->'position'->>'name' AS "positionTitle", gp."opponentRating",
           g."plyCount"::int AS plies
      FROM game_players gp
      JOIN games g ON g.id = gp."gameId"
     WHERE gp."userId" = ${userId}
       AND gp."endedAt" IS NOT NULL
       AND ${FINISHED}
       -- fix-r6: a legend game is found by the legend's name (its row is named by the legend). fix-r10 item 3
       -- (staging e3085453: "engine" listed the Brunswick & Isouard games): only by it, not by the stored engine name
       -- the row does not show; a legend game without a position title keeps the stored name.
       AND ((gp.mode <> 'LEGEND_BOT' AND gp."opponentName" ILIKE ${likePattern(q)} ESCAPE '\\')
            OR (gp.mode = 'LEGEND_BOT' AND COALESCE(NULLIF(g.meta->'position'->>'name', ''), gp."opponentName") ILIKE ${likePattern(q)} ESCAPE '\\'))
     ORDER BY gp."endedAt" DESC, gp."gameId" DESC
     LIMIT ${limit}`;
}

let serverIndex: readonly StaticEntry[] | null = null;

/** The server's static index: the pages and the help center's answers (module scope, built on first use). */
export async function serverStaticIndex(): Promise<readonly StaticEntry[]> {
  if (serverIndex) return serverIndex;
  const help = await import("@/content/help");
  const topics = new Map<string, string>(help.HELP_TOPICS.map((t) => [t.id, t.name]));
  serverIndex = [...STATIC_PAGES, ...helpEntriesFrom(help.HELP_ANSWERS.map((a) => ({ id: a.id, q: a.q, topic: topics.get(a.topic) })))];
  return serverIndex;
}

async function realDeps(): Promise<SearchDeps> {
  const [catalog, staticEntries] = await Promise.all([import("@/lib/data/p11-catalog-source.server"), serverStaticIndex()]);
  return {
    staticEntries,
    legends: catalog.getLegendCards,
    positions: catalog.listPracticePositions,
    openings: (q) => catalog.searchOpenings(q),
    myGames: searchMyGames,
    href: { legend: catalog.catalogHref.legend, position: catalog.catalogHref.position, opening: catalog.catalogHref.opening },
  };
}

/**
 * The route handlers' search: public (`member` null) or the member's (adds their games, dated in `timeZone`, the
 * member's archive zone).
 */
export async function searchCatalog(
  input: SearchInput,
  { member, timeZone }: { member: { id: bigint } | null; timeZone?: string },
): Promise<SearchResult[]> {
  return searchCatalogWith(input, { memberId: member?.id ?? null, timeZone }, await realDeps());
}
