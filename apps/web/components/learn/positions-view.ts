// The pure parts of the legend positions islands (phase-08 plan S1 `PositionsBrowser`, S2 `PositionPreview`; D8-17,
// D8-18): availability, the theme filter, the URL state, the selection and its keys, the preview bars and labels.
// No React and no CSS imports, so node:test loads it directly (positions-view.test.ts).
import type { PositionCard } from "@repo/contracts/http/catalog";
import { sideName } from "./legend-format";

// ── S1 PositionsBrowser ────────────────────────────────────────────────────────────────────────

/** D8-17: `availableFrom == null || availableFrom ≤ now`. */
export function isAvailable(item: Pick<PositionCard, "availableFrom">, nowMs: number): boolean {
  if (!item.availableFrom) return true;
  const t = Date.parse(item.availableFrom);
  return Number.isNaN(t) || t <= nowMs;
}

/** The theme chips of the set: every theme an item carries, most common first, then by key. */
export function themeChips(items: readonly Pick<PositionCard, "themes">[]): { key: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const it of items) for (const t of new Set(it.themes)) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1));
}

/** The rows shown: available at `nowMs`, and carrying any of `themes` (all when none is chosen). */
export function visibleItems<T extends Pick<PositionCard, "themes" | "availableFrom">>(items: readonly T[], themes: readonly string[], nowMs: number): T[] {
  return items.filter((it) => isAvailable(it, nowMs) && (themes.length === 0 || it.themes.some((t) => themes.includes(t))));
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `?p=<slug>&t=a,b` → state (unknown shapes dropped). */
export function parseBrowserParams(search: string): { slug: string | null; themes: string[] } {
  const params = new URLSearchParams(search);
  const p = params.get("p");
  const themes = (params.get("t") ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter((t) => /^[a-z][a-zA-Z]{2,30}$/.test(t));
  return { slug: p && SLUG_RE.test(p) && p.length <= 100 ? p : null, themes: [...new Set(themes)] };
}

/** The search string for a state, keeping every other parameter of `current` (`?` + params, or ""). */
export function browserSearch(current: string, state: { slug: string | null; themes: readonly string[] }): string {
  const params = new URLSearchParams(current);
  if (state.slug) params.set("p", state.slug);
  else params.delete("p");
  if (state.themes.length) params.set("t", state.themes.join(","));
  else params.delete("t");
  const s = params.toString().replace(/%2C/g, ",");
  return s ? `?${s}` : "";
}

/** The requested slug when it is shown, else the first shown item, else null. */
export function resolveSelection(visible: readonly Pick<PositionCard, "slug">[], requested: string | null): string | null {
  if (requested && visible.some((v) => v.slug === requested)) return requested;
  return visible[0]?.slug ?? null;
}

/** ↑/↓ (delta ∓1) and Home/End (±Infinity): the next selection, clamped to the list. */
export function stepSelection(visible: readonly Pick<PositionCard, "slug">[], current: string | null, delta: number): string | null {
  if (visible.length === 0) return null;
  if (delta === -Infinity) return visible[0]!.slug;
  if (delta === Infinity) return visible[visible.length - 1]!.slug;
  const i = Math.max(0, visible.findIndex((v) => v.slug === current));
  return visible[Math.min(visible.length - 1, Math.max(0, i + delta))]!.slug;
}

/** "5 positions" / "1 position". */
export function countLabel(n: number): string {
  return `${n} ${n === 1 ? "position" : "positions"}`;
}

/** The board's meta line: "Wijk aan Zee · 1999". */
export function metaLine(p: Pick<PositionCard, "event" | "year">): string {
  return [p.event?.trim() || null, p.year != null ? String(p.year) : null].filter(Boolean).join(" · ");
}

// ── S2 PositionPreview ─────────────────────────────────────────────────────────────────────────

type Side = "w" | "b";

/** The last name token ("Garry Kasparov" → "Kasparov"). */
function lastName(full: string): string {
  const t = full.trim().split(/\s+/).filter(Boolean);
  return t[t.length - 1] ?? full;
}

export type PreviewBar = { who: "engine" | "you"; side: Side; as: string; clock: string };

/** The two preview bars, top first: the engine plays the other side, the visitor the hero side (or the flip of it). */
export function previewBars(p: Pick<PositionCard, "white" | "black" | "heroSide" | "tc">, orientation: Side): { top: PreviewBar; bottom: PreviewBar } {
  const clock = previewClock(p.tc.initialSeconds);
  const bar = (side: Side): PreviewBar => ({
    who: side === p.heroSide ? "you" : "engine",
    side,
    as: lastName(side === "w" ? p.white : p.black),
    clock,
  });
  const bottom = bar(orientation);
  const top = bar(orientation === "w" ? "b" : "w");
  return { top, bottom };
}

/** "5:00" from seconds. */
export function previewClock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** D8-18: the member label of the play CTA. */
export function memberPlayLabel(heroLiving: boolean): string {
  return heroLiving ? "Play This Position" : "Play vs Bot";
}

/** The blurb's last sentence: "You play White from here." */
export function youPlayLine(heroSide: Side): string {
  return `You play ${sideName(heroSide)} from here.`;
}
