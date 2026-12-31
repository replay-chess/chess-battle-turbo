// Legend cards (phase-08 plan §8.2, D8-15, D8-18). Pure: the legends volume's rows → `LegendCard`s, the visibility
// rule, the labels, and the client-side search. Client-safe (type imports only), so the S5 browser island and ⌘K can
// run the same search the server tests.
import type { EraKey, LegendCard } from "@repo/contracts/http/catalog";

/** One legends-volume row (built by `legendsVolume()`; no DB ids, no bigint). */
export type LegendVolumeRow = {
  ref: string;
  slug: string;
  name: string;
  /** The free-text era ("Romantic Era"). */
  era: string;
  eraKey: EraKey | null;
  styleTag: string | null;
  birthPlace: string | null;
  bio: string | null;
  themes: string[];
  birthYear: number | null;
  deathYear: number | null;
  nationality: string | null;
  peakRating: number | null;
  shortDescription: string | null;
  playingStyle: string | null;
  profilePhotoUrl: string | null;
  portraitLicence: string | null;
  portraitCredit: string | null;
  /** Active, verified positions in which the legend played either side (D8-15's visibility count, plan §8.2). */
  positionsCount: number;
  /**
   * The ones the legend's page lists under "Positions to play" and the hero's Play button uses: the legend is the hero
   * side (the same rule as `playSlug` and `legendPositions`). The count shown on the card and the hero.
   */
  playableCount: number;
  /** Published lessons. */
  lessonsCount: number;
  /** The first playable position (hero side; practiceOrder NULLS LAST, eventDate, id). */
  playSlug: string | null;
};

/**
 * D8-15: the minimum positions a legend needs to be listed without a lesson. Production 8, every other env 1. An unset,
 * empty or non-integer `LEGEND_MIN_POSITIONS` is the default (`Number("")` is 0, which would list every legend). It is in
 * turbo.json's globalEnv, so the statically built pages and the runtime CAT-1 read the same value.
 */
export function legendMinPositions(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const text = env.LEGEND_MIN_POSITIONS?.trim();
  const raw = text ? Number(text) : Number.NaN;
  if (Number.isInteger(raw) && raw >= 0) return raw;
  return env.NEXT_PUBLIC_APP_ENV === "production" ? 8 : 1;
}

/** D8-15: `isActive AND isVisible` (the volume holds only those) `AND (positions ≥ min OR lessons ≥ 1)`. */
export function isVisibleLegend(row: Pick<LegendVolumeRow, "positionsCount" | "lessonsCount">, minPositions: number): boolean {
  return row.positionsCount >= minPositions || row.lessonsCount >= 1;
}

/** "1837–1884" | "born 1963" | "". */
export function yearsLabel(birthYear: number | null, deathYear: number | null): string {
  if (birthYear && deathYear) return `${birthYear}–${deathYear}`;
  if (birthYear && !deathYear) return `born ${birthYear}`;
  return "";
}

/** D8-18: alive (no death year) and born after 1900 — "Play This Position", factual copy, no endorsement. */
export function isLiving(birthYear: number | null, deathYear: number | null): boolean {
  return deathYear === null && birthYear !== null && birthYear > 1900;
}

/** "Paul Morphy" → "PM"; "Judit Polgár" → "JP"; one name → its first letter. */
export function initialsOf(name: string): string {
  const tokens = name.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "";
  const first = tokens[0]!.charAt(0);
  const last = tokens.length > 1 ? tokens[tokens.length - 1]!.charAt(0) : "";
  return (first + last).toUpperCase().slice(0, 3);
}

/** P12's admin-uploaded portrait key (lib/services/admin/uploads.ts `portraitKeyFor`), relative to the media base. */
const ADMIN_PORTRAIT_PATH = /^\/legends\/c[a-z0-9]{20,31}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

/**
 * A portrait is served over https. The one exception is a media base that is itself plain http on a loopback host
 * (the local S3 fake of the e2e stack, P12 INTEGRATE-FULL): a portrait on that same origin is accepted, so the admin
 * console's portrait upload can be walked to the public legend page locally. No deployed media URL is loopback.
 */
function mediaProtocolOk(photo: URL, media: URL): boolean {
  if (photo.protocol === "https:") return true;
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(media.hostname);
  return loopback && media.protocol === "http:" && photo.protocol === "http:";
}

/**
 * D8-18: a portrait only when it is on the media host AND has a licence and a credit (B12 writes the 256 px URL;
 * the 96 px file sits next to it). Anything else renders initials.
 */
export function portraitOf(
  row: Pick<LegendVolumeRow, "profilePhotoUrl" | "portraitLicence" | "portraitCredit">,
  mediaUrl: string | undefined,
): LegendCard["portrait"] {
  const url = row.profilePhotoUrl?.trim();
  if (!url || !row.portraitLicence?.trim() || !row.portraitCredit?.trim() || !mediaUrl) return null;
  let media: URL;
  let photo: URL;
  try {
    media = new URL(mediaUrl);
    photo = new URL(url);
  } catch {
    return null;
  }
  if (photo.host !== media.host || !mediaProtocolOk(photo, media)) return null;
  const m = /^(.*)-256\.webp$/.exec(photo.pathname);
  if (!m) {
    // P12 (phase-12 plan §4.12, ADM-9/ADM-7): a portrait replaced in the admin console is ONE 512 px image under
    // `legends/<legendRef>/<uuid>.<jpg|png|webp>` on the media host; both sizes show that file (`unoptimized`).
    const base = media.pathname.replace(/\/+$/, "");
    const rest = photo.pathname.startsWith(`${base}/`) ? photo.pathname.slice(base.length) : null;
    if (!rest || !ADMIN_PORTRAIT_PATH.test(rest)) return null;
    return { url96: photo.toString(), url256: photo.toString(), credit: row.portraitCredit.trim().slice(0, 160) };
  }
  const url96 = new URL(photo.toString());
  url96.pathname = `${m[1]}-96.webp`;
  return { url96: url96.toString(), url256: photo.toString(), credit: row.portraitCredit.trim().slice(0, 160) };
}

const ERA_RANK: Record<EraKey, number> = { romantic: 0, classical: 1, soviet: 2, modern: 3 };

/** The legend's display short name: the last name token ("Morphy", "Kasparov"). */
export function shortNameOf(name: string): string {
  const tokens = name.trim().split(/\s+/).filter(Boolean);
  return (tokens[tokens.length - 1] ?? name).slice(0, 20);
}

export function toLegendCard(row: LegendVolumeRow, mediaUrl: string | undefined): LegendCard {
  return {
    slug: row.slug,
    ref: row.ref,
    name: row.name.slice(0, 60),
    initials: initialsOf(row.name),
    years: yearsLabel(row.birthYear, row.deathYear),
    living: isLiving(row.birthYear, row.deathYear),
    eraKey: row.eraKey,
    style: row.styleTag ? row.styleTag.slice(0, 16) : null,
    portrait: portraitOf(row, mediaUrl),
    // What the visitor is told is what the page lists: "2 positions" on Topalov's page, which plays none of them (he is
    // the opponent in both), was a broken promise (staging pass 8-9-11 m5). Visibility still counts either side (D8-15).
    positionsCount: row.playableCount,
    lessonsCount: row.lessonsCount,
    playSlug: row.playSlug,
  };
}

/** Display order (§8.2): romantic, classical, soviet, modern (unknown era last), then name. */
export function compareLegends(a: Pick<LegendCard, "eraKey" | "name">, b: Pick<LegendCard, "eraKey" | "name">): number {
  const ea = a.eraKey ? ERA_RANK[a.eraKey] : 9;
  const eb = b.eraKey ? ERA_RANK[b.eraKey] : 9;
  return ea - eb || a.name.localeCompare(b.name, "en");
}

/** CAT-1 / S5: the visible legends as cards, in display order (≤ 60). */
export function legendCards(
  rows: readonly LegendVolumeRow[],
  opts: { minPositions: number; mediaUrl: string | undefined },
): LegendCard[] {
  return rows
    .filter((r) => isVisibleLegend(r, opts.minPositions))
    .map((r) => toLegendCard(r, opts.mediaUrl))
    .sort(compareLegends)
    .slice(0, 60);
}

/** NFD, strip diacritics, lower-case, collapse whitespace. */
export function foldText(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Accent-insensitive token-prefix search (§8.2): a legend matches when every query token is a prefix of some name
 * token ("j pol" → Judit Polgár; "capa" → Capablanca). An empty query matches everything.
 */
export function searchLegends<T extends Pick<LegendCard, "name">>(cards: readonly T[], query: string): T[] {
  const q = foldText(query).split(" ").filter(Boolean);
  if (q.length === 0) return [...cards];
  return cards.filter((card) => {
    const tokens = foldText(card.name).split(/[\s\-'.]+/).filter(Boolean);
    return q.every((t) => tokens.some((n) => n.startsWith(t)));
  });
}

/** The era chips with at least one legend (a chip with 0 legends is hidden), in display order. */
export function eraChips(cards: readonly Pick<LegendCard, "eraKey">[]): { key: EraKey; count: number }[] {
  const counts = new Map<EraKey, number>();
  for (const c of cards) if (c.eraKey) counts.set(c.eraKey, (counts.get(c.eraKey) ?? 0) + 1);
  return (Object.keys(ERA_RANK) as EraKey[]).filter((k) => counts.has(k)).map((key) => ({ key, count: counts.get(key)! }));
}
