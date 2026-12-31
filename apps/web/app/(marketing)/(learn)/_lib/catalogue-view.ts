// Pure view helpers of the public legend pages (phase-08 plan S1, S2, S5, S6, S12): titles, sub-lines, the guide's
// era groups and learning path, the time-control class, the JSON-LD documents, and the build-time fallback rule.
// No React, no I/O: the server loaders in ./catalogue.ts and the unit tests share them.
import type { EraKey, LegendCard, PositionCard } from "@repo/contracts/http/catalog";
import { BASE_URL } from "@/lib/seo";

// ── build without a catalogue ────────────────────────────────────────────────────────────────────────────────────

/**
 * True for the error a catalogue read raises on a database that has no catalogue tables: Postgres `42P01` (undefined
 * table), as Prisma reports it (`P2010` with `meta.code`, or the message), or no `DATABASE_URL` at all.
 */
export function isMissingCatalogue(err: unknown, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if (!env.DATABASE_URL) return true;
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  if (e.code === "42P01" || e.meta?.code === "42P01") return true;
  return typeof e.message === "string" && /relation "[^"]+" does not exist/.test(e.message);
}

/**
 * The verify job of CI builds the app against an empty Postgres ("the build must not need a database"), so a static
 * Learn page prerendered at build time may find no catalogue tables. Only then (build phase AND missing tables) does a
 * page render its empty state instead of failing the build; a transient error on a real build still fails it, so a
 * broken page is never baked into the CDN (the pages never revalidate on a timer, D8-17).
 */
export function fallBackAtBuild(err: unknown, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.NEXT_PHASE === "phase-production-build" && isMissingCatalogue(err, env);
}

// ── names and lines ──────────────────────────────────────────────────────────────────────────────────────────────

/** The last name token: "Garry Kasparov" → "Kasparov"; "D. Byrne" → "Byrne". */
export function shortName(full: string): string {
  const tokens = full.trim().split(/\s+/).filter(Boolean);
  return tokens[tokens.length - 1] ?? full;
}

/** The full-move number of a FEN (field 6), 1 when absent. */
export function moveNumberOf(fen: string): number {
  const n = Number(fen.trim().split(/\s+/)[5]);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/**
 * S6 "Positions to play" row title: "vs Anderssen, move 14" — the opponent from the position's title when the title
 * reads "<Legend> vs <Opponent>" (or the reverse), else from the opponent's name; then the move number.
 */
export function positionRowTitle(
  p: Pick<PositionCard, "white" | "black" | "heroSide" | "fen"> & { title: string | null },
  legendName: string,
): string {
  const legend = shortName(legendName).toLowerCase();
  let opponent: string | null = null;
  const parts = p.title?.split(/\s+vs\.?\s+/i) ?? [];
  if (parts.length === 2) {
    const [a, b] = parts.map((s) => s.trim());
    if (a && b && shortName(a).toLowerCase() === legend) opponent = b;
    else if (a && b && shortName(b).toLowerCase() === legend) opponent = a;
  }
  if (!opponent) opponent = shortName(p.heroSide === "w" ? p.black : p.white);
  return `vs ${opponent}, move ${moveNumberOf(p.fen)}`.slice(0, 80);
}

/** S6 famous game line: "Morphy vs Duke Karl of Brunswick and Count Isouard · Paris Opera 1858". */
export function lessonSubLine(l: { whiteName: string; blackName: string; event: string | null; year: number | null }): string {
  const who = `${shortName(l.whiteName)} vs ${l.blackName.trim()}`;
  const event = l.event?.trim() ?? "";
  const when = l.year && !event.includes(String(l.year)) ? `${event ? `${event} ` : ""}${l.year}` : event;
  return when ? `${who} · ${when}` : who;
}

/** S2 eyebrow: "Wijk aan Zee · 1999 · Round 4", skipping what is unknown. */
export function eventLine(p: Pick<PositionCard, "event" | "year"> & { round?: string | null }): string {
  return [p.event?.trim() || null, p.year != null ? String(p.year) : null, p.round?.trim() || null].filter(Boolean).join(" · ");
}

/** The time-control class of a position clock, by the estimated game length (initial + 40 × increment). */
export function tcClass(tc: PositionCard["tc"]): "Bullet" | "Blitz" | "Rapid" | "Classical" {
  const est = tc.initialSeconds + 40 * tc.incrementSeconds;
  if (est < 180) return "Bullet";
  if (est < 480) return "Blitz";
  if (est < 1500) return "Rapid";
  return "Classical";
}

/** "5:00" from seconds. */
export function clockLabel(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

// ── S12 guide ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The guide's era cards (V3LearnLegends "Four eras, four ideas"): the period and the idea are the board's copy. */
export const GUIDE_ERAS: readonly { key: EraKey; label: string; period: string; idea: string }[] = [
  { key: "romantic", label: "Romantic", period: "1850s", idea: "Attack first, count later" },
  { key: "classical", label: "Classical", period: "1920s", idea: "Simplify into won endgames" },
  { key: "soviet", label: "Soviet", period: "1950s", idea: "Preparation and the initiative" },
  { key: "modern", label: "Modern", period: "1970s–", idea: "Precision and dynamic play" },
];

export type EraGroup = (typeof GUIDE_ERAS)[number] & { names: string[] };

/** The visible legends of each era, by short name in catalogue order (an era without one gets no names). */
export function eraGroups(cards: readonly Pick<LegendCard, "eraKey" | "name">[]): EraGroup[] {
  return GUIDE_ERAS.map((era) => ({ ...era, names: cards.filter((c) => c.eraKey === era.key).map((c) => shortName(c.name)) }));
}

export type PathLesson = {
  slug: string;
  title: string;
  idea: string;
  legendSlug: string;
  legendName: string;
  legendShort: string;
  year: number;
  pathOrder: number | null;
};

/** S12 "Start with these five games": published lessons on the learning path, in `pathOrder`, at most five. */
export function pathLessons<T extends Pick<PathLesson, "pathOrder" | "slug">>(lessons: readonly T[]): T[] {
  return lessons
    .filter((l) => l.pathOrder !== null)
    .sort((a, b) => (a.pathOrder ?? 0) - (b.pathOrder ?? 0) || (a.slug < b.slug ? -1 : 1))
    .slice(0, 5);
}

const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five"];

/** "Start with these five games" / "Start with this game". */
export function pathHeading(n: number): string {
  if (n === 1) return "Start with this game";
  return `Start with these ${NUMBER_WORDS[n] ?? n} games`;
}

// ── JSON-LD ──────────────────────────────────────────────────────────────────────────────────────────────────────

export function breadcrumbJsonLd(items: readonly { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: `${BASE_URL}${it.path}` })),
  };
}

/** S1 / S5: a collection page with its items. */
export function collectionJsonLd(opts: { name: string; description: string; path: string; items: readonly { name: string; path: string }[] }) {
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: opts.name,
    description: opts.description,
    url: `${BASE_URL}${opts.path}`,
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: opts.items.length,
      itemListElement: opts.items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, url: `${BASE_URL}${it.path}` })),
    },
  };
}

/** S2: the game as a `CreativeWork` (about both players; the event year). */
export function positionJsonLd(p: Pick<PositionCard, "slug" | "white" | "black" | "event" | "year" | "blurb" | "label">) {
  return {
    "@context": "https://schema.org",
    "@type": "CreativeWork",
    name: `${p.white} vs ${p.black}`,
    description: p.blurb ?? p.label,
    url: `${BASE_URL}/legends/positions/${p.slug}`,
    about: [
      { "@type": "Person", name: p.white },
      { "@type": "Person", name: p.black },
    ],
    ...(p.year ? { dateCreated: String(p.year) } : {}),
    ...(p.event ? { locationCreated: { "@type": "Place", name: p.event } } : {}),
  };
}

/** S6: the legend as a `Person` (the legacy page's entity + a Wikipedia `sameAs`). */
export function legendJsonLd(l: {
  slug: string;
  name: string;
  description: string | null;
  birthYear: number | null;
  deathYear: number | null;
  nationality: string | null;
  image: string | null;
}) {
  return {
    "@context": "https://schema.org",
    "@type": "Person",
    name: l.name,
    url: `${BASE_URL}/legends/${l.slug}`,
    ...(l.description ? { description: l.description } : {}),
    ...(l.image ? { image: l.image } : {}),
    ...(l.nationality ? { nationality: l.nationality } : {}),
    ...(l.birthYear ? { birthDate: String(l.birthYear) } : {}),
    ...(l.deathYear ? { deathDate: String(l.deathYear) } : {}),
    jobTitle: "Chess player",
    knowsAbout: ["Chess"],
    // Entity link for the knowledge graph: legends are known by their common names; a miss is harmless.
    sameAs: [`https://en.wikipedia.org/wiki/${encodeURIComponent(l.name.trim().replace(/\s+/g, "_"))}`],
  };
}
