// Catalogue slugs (phase-08 plan 8.1, D8-5; OD-2: legends by full name). Pure: shared by B3/B11 (the scripts that
// write them), the volumes and the redirects. A slug never changes once written: every assign* function takes the
// rows that already have one as fixed and only fills the rest.

/** Slug length cap (legends.slug and chess_positions.slug are VarChar(80); an opening's suffix stays within 100). */
export const SLUG_MAX = 80;
/** Path segments the catalogue routes use for themselves (plan 8.1); never produced as a slug. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set(["index", "eco", "search", "drill", "positions"]);
/** A cuid (contracts `Ref`): the old catalogue URLs redirect from these. */
export const CUID_RE = /^c[a-z0-9]{20,31}$/;

export function isCuid(s: string): boolean {
  return CUID_RE.test(s);
}

/** Cuts at `max` characters, on a "-" boundary when the cut would split a word. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  if (s[max] === "-") return head.replace(/-+$/, "");
  const at = head.lastIndexOf("-");
  return (at > 0 ? head.slice(0, at) : head).replace(/-+$/, "");
}

/**
 * NFD, strip diacritics, lower-case, "&" → "and", every run outside [a-z0-9] → "-", trim "-", cut at 80 on a "-"
 * boundary. "José Raúl Capablanca" → "jose-raul-capablanca".
 */
export function slugify(input: string, max: number = SLUG_MAX): string {
  const s = input
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cut(s, max);
}

/** `base`, else `base-2`, `base-3`, … (never a reserved or taken slug; the suffix fits within `max`). Adds it to `taken`. */
export function uniqueSlug(base: string, taken: Set<string>, max: number = SLUG_MAX): string {
  const root = base === "" ? "item" : base;
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const candidate = `${cut(root, max - suffix.length)}${suffix}`;
    if (!taken.has(candidate) && !RESERVED_SLUGS.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
}

type Id = bigint | number | string;
const cmpId = (a: Id, b: Id) => {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

export interface SlugRow {
  id: Id;
  slug: string | null;
}

/** Legends: slugify(name), collisions -2, -3 in id order. Returns only the rows that get a new slug. */
export function assignLegendSlugs<T extends SlugRow & { name: string }>(rows: readonly T[]): Map<T["id"], string> {
  const taken = new Set(rows.flatMap((r) => (r.slug ? [r.slug] : [])));
  const out = new Map<T["id"], string>();
  for (const r of [...rows].sort((a, b) => cmpId(a.id, b.id))) {
    if (r.slug) continue;
    out.set(r.id, uniqueSlug(slugify(r.name), taken));
  }
  return out;
}

export interface PositionSlugInput extends SlugRow {
  whitePlayerName: string | null;
  blackPlayerName: string | null;
  year: number | null;
  title?: string | null;
  tournamentName?: string | null;
}

/** Player-name placeholders of the old seed rows ("Various" vs "Various"): not a player, so the title is used. */
const PLACEHOLDER_PLAYERS: ReadonlySet<string> = new Set(["various", "unknown", "?", "n/a", "na", "-"]);
const isPlayer = (name: string | null | undefined): name is string => !!name && !PLACEHOLDER_PLAYERS.has(name.trim().toLowerCase());

/** "<white> <black> <year>" (plan 8.1), else the title or tournament name, else "position". */
export function positionSlugBase(p: Omit<PositionSlugInput, "id" | "slug">): string {
  if (isPlayer(p.whitePlayerName) && isPlayer(p.blackPlayerName)) {
    return slugify([p.whitePlayerName, p.blackPlayerName, p.year ?? ""].join(" "));
  }
  return slugify(p.title || p.tournamentName || "position");
}

/** Non-practice positions: positionSlugBase, collisions -2 in id order. `alsoTaken` = slugs held elsewhere (editorial ones). */
export function assignPositionSlugs<T extends PositionSlugInput>(rows: readonly T[], alsoTaken: Iterable<string> = []): Map<T["id"], string> {
  const taken = new Set([...alsoTaken, ...rows.flatMap((r) => (r.slug ? [r.slug] : []))]);
  const out = new Map<T["id"], string>();
  for (const r of [...rows].sort((a, b) => cmpId(a.id, b.id))) {
    if (r.slug) continue;
    out.set(r.id, uniqueSlug(positionSlugBase(r), taken));
  }
  return out;
}

export interface OpeningSlugInput extends SlugRow {
  name: string;
  eco: string;
  moveCount: number;
  isMainline?: boolean;
}

/**
 * Openings (plan 8.1, B3): group by exact name. The row with the fewest plies, then the lowest ECO, then the lowest
 * id owns slugify(name) and isMainline = true; every other row gets slugify(name)-<eco lower-case> (then -2) and
 * isMainline = false. Rows that already have a slug keep it (and their isMainline).
 */
export function assignOpeningSlugs<T extends OpeningSlugInput>(rows: readonly T[]): Map<T["id"], { slug: string; isMainline: boolean }> {
  const taken = new Set(rows.flatMap((r) => (r.slug ? [r.slug] : [])));
  const groups = new Map<string, T[]>();
  for (const r of rows) groups.set(r.name, [...(groups.get(r.name) ?? []), r]);
  const out = new Map<T["id"], { slug: string; isMainline: boolean }>();
  const ordered = (list: T[]) =>
    [...list].sort((a, b) => a.moveCount - b.moveCount || (a.eco < b.eco ? -1 : a.eco > b.eco ? 1 : 0) || cmpId(a.id, b.id));
  // Mainlines first across all names, so a bare name slug is never taken by another name's suffixed variant.
  const plans = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, list]) => ({ name, list: ordered(list) }));
  for (const { name, list } of plans) {
    const owner = list[0]!;
    if (owner.slug) continue;
    if (list.some((r) => r.slug && r.isMainline)) continue;
    out.set(owner.id, { slug: uniqueSlug(slugify(name), taken), isMainline: true });
  }
  for (const { name, list } of plans) {
    for (const r of list) {
      if (r.slug || out.has(r.id)) continue;
      const base = slugify(name, SLUG_MAX);
      out.set(r.id, { slug: uniqueSlug(`${base}-${r.eco.toLowerCase()}`, taken, SLUG_MAX + 4), isMainline: false });
    }
  }
  return out;
}

/** Era key (plan 8.2, B3): the six free-text eras → four keys; unknown → null. */
const ERA_KEYS: Record<string, "romantic" | "classical" | "soviet" | "modern"> = {
  "romantic era": "romantic",
  "classical era": "classical",
  "hypermodern era": "classical",
  "soviet era": "soviet",
  "modern era": "modern",
  "contemporary era": "modern",
};
export type EraKey = "romantic" | "classical" | "soviet" | "modern";
export const ERA_ORDER: readonly EraKey[] = ["romantic", "classical", "soviet", "modern"];

export function eraKeyOf(era: string | null | undefined): EraKey | null {
  if (!era) return null;
  return ERA_KEYS[era.trim().toLowerCase()] ?? null;
}
