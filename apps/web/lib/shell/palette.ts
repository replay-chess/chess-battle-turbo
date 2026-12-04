// Command palette rows and filtering (SPEC 8.2 CommandPalette). Pure: the
// component maps ids to icons and runs the actions.
//
// P7 (phase-07 plan §4.4, §5.5): the Ask mode's copy and chips. The Ask row is always last ("Ask the coach: “{q}”"),
// Tab switches to the ask panel, and Ask goes to the coach (lib/coach/links.ts `paletteAskPath`). Hidden with the
// `coach` flag off and for non-members; offline it is disabled ("Needs a connection") and the chips are the static ones.
import { destination, destinationHref, isEnabled, membershipHref, type Me, type NavFlags } from "../nav/destinations";

export type PaletteGroup = "goto" | "actions" | "legends";
export type PaletteAction = "shortcuts" | "theme" | "signout";

export type PaletteRow = {
  /** testid `palette-item-<id>` */
  id: string;
  group: PaletteGroup;
  /** Title Case. */
  title: string;
  hint?: string;
  href?: string;
  action?: PaletteAction;
};

export const PALETTE_GROUPS: { id: PaletteGroup; heading: string }[] = [
  { id: "goto", heading: "Go To" },
  { id: "actions", heading: "Actions" },
  { id: "legends", heading: "Legends" },
];

export const QUICK_MATCH_HREF = "/queue?time=300&increment=3";

/** The Weakness Profile row's target: `?from=palette` feeds `weakness_viewed.entry` (phase-06 plan §10.1). */
export const WEAKNESS_PALETTE_HREF = "/train/weakness?from=palette";

/**
 * The Phase 1 rows, in curated order. Home, Train, Mistake Bank and Review join with their flags (`home`, `train`,
 * `review-v3`), as the sidebar shows them (staging 2026-12-03 N1). P6 (phase-06 plan §7.8) adds "Weakness Profile"
 * (G then W) while the viewer has `train` and `weakness` on; hidden otherwise ("no dead links").
 */
export function buildPaletteRows({
  me,
  isAdmin,
  theme,
  demo = false,
  flags,
}: {
  me: Me;
  isAdmin: boolean;
  /** The resolved theme now; the row offers the other one. */
  theme: "light" | "dark";
  demo?: boolean;
  /** The shell's destination flags (P6: the Weakness Profile row). */
  flags?: NavFlags;
}): PaletteRow[] {
  type GoKey = "home" | "play" | "tournaments" | "train" | "bank" | "legends" | "openings" | "review" | "profile";
  const go = (key: GoKey, hint?: string): PaletteRow => {
    const d = destination(key);
    return { id: key, group: "goto", title: d.label, hint, href: destinationHref(d, me, { demo, flags }) };
  };
  const lit = (key: "home" | "train" | "bank" | "review", hint?: string): PaletteRow[] =>
    isEnabled(destination(key), flags) ? [go(key, hint)] : [];
  const rows: PaletteRow[] = [
    ...lit("home", "G then H"),
    go("play", "G then P"),
    go("tournaments"),
    ...lit("train"),
    ...lit("bank", "G then M"),
    go("legends", "G then L"),
    go("openings"),
    ...(isEnabled(destination("weakness"), flags)
      ? [{ id: "weakness", group: "goto" as const, title: destination("weakness").label, hint: "G then W", href: demo ? "#weakness" : WEAKNESS_PALETTE_HREF }]
      : []),
    ...lit("review", "G then R"),
    go("profile"),
    { id: "membership", group: "goto", title: "Membership", href: membershipHref(me, demo, flags) },
    { id: "find-opponent", group: "actions", title: "Find an Opponent · 5+3", href: QUICK_MATCH_HREF },
    { id: "challenge", group: "actions", title: "Challenge a Friend", href: "/challenge/new" },
    { id: "shortcuts", group: "actions", title: "Keyboard Shortcuts", hint: "?", action: "shortcuts" },
    {
      id: "theme",
      group: "actions",
      title: theme === "dark" ? "Switch to Light Theme" : "Switch to Dark Theme",
      action: "theme",
    },
  ];
  if (isAdmin) rows.push({ id: "admin", group: "actions", title: "Admin", href: "/admin" });
  if (!demo) rows.push({ id: "signout", group: "actions", title: "Sign Out", action: "signout" });
  return rows;
}

/** Case-insensitive substring match on `title + " " + hint`; keeps group order. */
export function filterRows(rows: PaletteRow[], query: string): PaletteRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) => `${r.title} ${r.hint ?? ""}`.toLowerCase().includes(q));
}

export type LegendHit = { referenceId: string; name: string; isVisible?: boolean };

export const LEGEND_SEARCH_MIN = 2;
export const LEGEND_SEARCH_MAX = 5;
export const LEGEND_SEARCH_DEBOUNCE_MS = 150;

export function legendSearchUrl(query: string): string {
  return `/api/legends/search?name=${encodeURIComponent(query.trim())}`;
}

/** Reads `{ success, data: { legends } }`; anything else is no hits. */
export function parseLegendSearch(json: unknown): LegendHit[] {
  const legends = (json as { data?: { legends?: unknown } } | null)?.data?.legends;
  if (!Array.isArray(legends)) return [];
  return legends.filter(
    (l): l is LegendHit => Boolean(l) && typeof l.referenceId === "string" && typeof l.name === "string",
  );
}

/** Keep only visible legends (a hidden legend's page 404s), at most 5. */
export function legendRows(legends: LegendHit[]): PaletteRow[] {
  return legends
    .filter((l) => l.isVisible === true)
    .slice(0, LEGEND_SEARCH_MAX)
    .map((l) => ({
      id: `legend-${l.referenceId}`,
      group: "legends" as const,
      title: l.name,
      hint: "Legend",
      href: `/legends/${encodeURIComponent(l.referenceId)}`,
    }));
}

// ── P7: Ask mode (phase-07 plan §4.4, §5.5; V3CommandPalette `ask`) ─────────────────────────────────────────────────

export const PALETTE_PLACEHOLDER = "Search pages, legends, actions…";
export const PALETTE_ASK_PLACEHOLDER = "Search pages, legends, actions… or ask the coach";

export const PALETTE_ASK_COPY = {
  /** The question the Ask row and panel use while the query is empty. */
  placeholderQuestion: "Why did I lose my last game?",
  rowHint: "About your last game, a position or an opening",
  noMatch: "No pages or actions match. Ask the coach instead?",
  offline: "Needs a connection",
  back: "Back to Search",
  tag: "Ask the coach",
  suggested: "Suggested",
  ask: "Ask",
  footer: "↑ ↓ move · ↵ open · Tab ask the coach · Esc close",
} as const;

/** The question the Ask mode sends: the query, or the placeholder question when it is empty. */
export function askQuestion(query: string): string {
  const q = query.trim();
  return q ? q : PALETTE_ASK_COPY.placeholderQuestion;
}

/** "Ask the coach: “{q}”" (the row's label). */
export function askRowLabel(query: string): string {
  return `Ask the coach: “${askQuestion(query)}”`;
}

/**
 * The static chips (offline, or before CO-8 answers): the board's three, adjusted per §4.4. "What should I study this
 * week?" needs Phase 6's weakness profile, which is not here yet, so it is not offered.
 */
export const STATIC_ASK_CHIPS: readonly string[] = ["Why did I lose my last game?", "What should I work on next?", "Explain my last opening"];

/** The chips the panel shows: CO-8's labels when they arrived (max 4), else the static ones. */
export function askChips(suggestions: readonly { label: string }[] | null | undefined): string[] {
  const live = (suggestions ?? []).map((s) => s.label).filter((l) => l.trim() !== "");
  return (live.length ? live : [...STATIC_ASK_CHIPS]).slice(0, 4);
}

// ── Phase 8 L7: the legends group from the catalogue (CAT-1), on slugs, while `learn-v3` is on ─────────────────────
/** CAT-1 without `?v=`: the current catalogue (`public-static`), fetched once per palette session. */
export const CATALOG_LEGENDS_URL = "/api/legends";

export type CatalogLegendHit = { slug: string; name: string };

/** Reads CAT-1's `{ data: LegendCard[] }`; anything else is no legends (no zod in the shell chunk). */
export function parseCatalogLegends(json: unknown): CatalogLegendHit[] {
  const data = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  return data.filter(
    (l): l is CatalogLegendHit => Boolean(l) && typeof l.slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(l.slug) && typeof l.name === "string",
  );
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

/** Every query word starts a word of the name ("morphy", "paul mor", "Capa"); at most 5 rows, `/legends/<slug>`. */
export function catalogLegendRows(legends: readonly CatalogLegendHit[], query: string): PaletteRow[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return legends
    .filter((l) => {
      const tokens = fold(l.name).split(/[\s\-'.’]+/).filter(Boolean);
      return words.every((w) => tokens.some((t) => t.startsWith(w)));
    })
    .slice(0, LEGEND_SEARCH_MAX)
    .map((l) => ({ id: `legend-${l.slug}`, group: "legends" as const, title: l.name, hint: "Legend", href: `/legends/${l.slug}` }));
}
