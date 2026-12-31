/**
 * Display helpers shared by the Learn kit's legend and position components (pure, no React): era names, the
 * "positions · lessons" count line, theme labels. Kept out of the components so islands and server pages agree.
 */
import type { EraKey } from "@repo/contracts/http/catalog";

export const ERA_LABEL: Record<EraKey, string> = {
  romantic: "Romantic",
  classical: "Classical",
  soviet: "Soviet",
  modern: "Modern",
};

/** "1 position" / "12 positions". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "12 positions · 5 lessons"; lessons are left out when there are none (S5). */
export function countsLine(positions: number, lessons: number): string {
  const parts: string[] = [];
  // "0 positions" only when there is nothing else to say (a legend with lessons and nothing to play shows the lessons).
  if (positions > 0 || lessons === 0) parts.push(plural(positions, "position", "positions"));
  if (lessons > 0) parts.push(plural(lessons, "lesson", "lessons"));
  return parts.join(" · ");
}

/** "1837–1884 · Romantic · Attack", skipping what is unknown. */
export function legendMetaLine(years: string, eraKey: EraKey | null, style: string | null): string {
  return [years, eraKey ? ERA_LABEL[eraKey] : null, style].filter((s): s is string => !!s && s.trim() !== "").join(" · ");
}

/** A theme key as a tag label: "sacrifice" → "Sacrifice", "kingsideAttack" → "Kingside attack". */
export function themeLabel(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "White" | "Black". */
export const sideName = (side: "w" | "b") => (side === "w" ? "White" : "Black");

/** "5+3" from a position clock. */
export function tcLabel(tc: { initialSeconds: number; incrementSeconds: number }): string {
  const min = tc.initialSeconds / 60;
  return `${Number.isInteger(min) ? min : min.toFixed(1)}+${tc.incrementSeconds}`;
}
