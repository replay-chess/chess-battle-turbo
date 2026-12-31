// The one legend-practice set, availability and "Next position" (phase-08 plan 8.3, D8-2, D8-17). Pure.
//   - the set = active, verified positions with practiceOrder, ordered by practiceOrder, id (KT 1, BF 2, AK 3, TS 4,
//     Opera 5 at launch);
//   - available(p, now) = availableFrom is null or ≤ now (servers pass ctx.now; static pages mark the rest upcoming);
//   - nextInSet(slug, now) = the next available item after `slug`, wrapping; null when nothing else is available. A
//     position outside the set uses its hero legend's own positions (practiceOrder NULLS LAST, eventDate, id);
//   - upcomingHint = "{Legend} positions arrive in {Month}" from the earliest future availableFrom.

export interface PracticeItem {
  slug: string;
  id: bigint | number | string;
  isActive: boolean;
  /** verifiedAt is set. */
  verified: boolean;
  practiceOrder: number | null;
  availableFrom: Date | string | null;
  /** Slug of the legend on the hero side (null when the hero is not a legend). */
  heroLegendSlug: string | null;
  /** Display name of that legend (for the hint). */
  heroLegendName?: string | null;
  eventDate?: Date | string | null;
}

const big = (v: bigint | number | string) => BigInt(typeof v === "number" ? Math.trunc(v) : v);
const cmpId = (a: PracticeItem, b: PracticeItem) => {
  const x = big(a.id);
  const y = big(b.id);
  return x < y ? -1 : x > y ? 1 : 0;
};
const ms = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).getTime());

export function available(p: Pick<PracticeItem, "availableFrom">, now: Date): boolean {
  const t = ms(p.availableFrom);
  return t === null || t <= now.getTime();
}

const playable = (p: PracticeItem) => p.isActive && p.verified;

/** The practice set in order (every item, available or not). */
export function practiceSet<T extends PracticeItem>(items: readonly T[]): T[] {
  return items
    .filter((p) => playable(p) && p.practiceOrder !== null)
    .sort((a, b) => a.practiceOrder! - b.practiceOrder! || cmpId(a, b));
}

/** A legend's own positions (hero side), practiceOrder NULLS LAST, then eventDate, then id. */
export function legendSet<T extends PracticeItem>(items: readonly T[], legendSlug: string): T[] {
  return items
    .filter((p) => playable(p) && p.heroLegendSlug === legendSlug)
    .sort((a, b) => {
      if (a.practiceOrder !== b.practiceOrder) {
        if (a.practiceOrder === null) return 1;
        if (b.practiceOrder === null) return -1;
        return a.practiceOrder - b.practiceOrder;
      }
      const ea = ms(a.eventDate);
      const eb = ms(b.eventDate);
      if (ea !== eb) {
        if (ea === null) return 1;
        if (eb === null) return -1;
        return ea - eb;
      }
      return cmpId(a, b);
    });
}

function nextIn<T extends PracticeItem>(list: readonly T[], slug: string, now: Date): T | null {
  const idx = list.findIndex((p) => p.slug === slug);
  if (idx < 0) return list.find((p) => available(p, now)) ?? null;
  for (let k = 1; k < list.length; k++) {
    const cand = list[(idx + k) % list.length]!;
    if (available(cand, now)) return cand;
  }
  return null;
}

/** The next position after `slug` (wrapping), or null when no other item is available. */
export function nextInSet<T extends PracticeItem>(items: readonly T[], slug: string, now: Date): T | null {
  const set = practiceSet(items);
  if (set.some((p) => p.slug === slug)) return nextIn(set, slug, now);
  const current = items.find((p) => p.slug === slug);
  if (!current?.heroLegendSlug) return null;
  return nextIn(legendSet(items, current.heroLegendSlug), slug, now);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** CAT-5 `meta.hint`: "{Legend} positions arrive in {Month}" (UTC month of the earliest future item), else null. */
export function upcomingHint(items: readonly PracticeItem[], now: Date): string | null {
  const future = items
    .filter((p) => playable(p) && !available(p, now))
    .sort((a, b) => ms(a.availableFrom)! - ms(b.availableFrom)! || cmpId(a, b))[0];
  if (!future) return null;
  const month = MONTHS[new Date(ms(future.availableFrom)!).getUTCMonth()]!;
  const who = future.heroLegendName?.trim();
  return who ? `${who} positions arrive in ${month}` : `New positions arrive in ${month}`;
}
