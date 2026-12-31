// Preferences → `<html>` attributes (phase-10 plan §4.6-4.9, §5.2 "Store seeding"; D5): the board theme, coordinates,
// last-move and legal-move marks, piece shadow, size and animation, the material difference, motion and the dark-mode
// board dim are CSS, driven by `data-*` attributes on the root element (app/globals.css and components/board/board.css
// read them). So a change shows in the same frame on every board of the page without a React render, and the pre-paint
// bootstrap (./bootstrap.ts) can set them before the first frame from the same table. The theme is the `dark`/`light`
// class next-themes uses (`attribute="class"`), with `color-scheme`.
//
// Pure apart from `applyPrefsToDocument` (which only writes the attributes it is given). Zod-free (client chunks).

/** One attribute: [name, section, leaf]. Booleans render "on"/"off"; strings as they are. */
export type AttrRule = readonly [attr: string, section: "board" | "pieces" | "appearance", leaf: string];

/** The table both this module and the inline bootstrap script apply (keep it data: the script embeds it as JSON). */
export const PREF_ATTRS: readonly AttrRule[] = [
  ["data-board-theme", "board", "theme"],
  ["data-board-coords", "board", "coords"],
  ["data-board-last", "board", "lastMove"],
  ["data-board-legal", "board", "legalMoves"],
  ["data-piece-shadow", "pieces", "shadow"],
  ["data-piece-size", "pieces", "size"],
  ["data-piece-anim", "pieces", "animation"],
  ["data-material", "pieces", "materialDiff"],
  ["data-motion", "appearance", "motion"],
  ["data-board-dim", "appearance", "dimBoardInDark"],
] as const;

/** The legacy next-themes key: the bootstrap keeps it equal to the synced theme, so both agree on every load. */
export const THEME_STORAGE_KEY = "chess-battle-theme";

type Sectioned = Partial<Record<"board" | "pieces" | "appearance", Record<string, unknown> | undefined>>;

function attrValue(value: unknown): string | null {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "string" && /^[a-z0-9-]{1,24}$/.test(value)) return value;
  return null;
}

/** The attribute values for a prefs document (missing or invalid leaves are left out: the CSS defaults apply). */
export function prefAttributes(prefs: Sectioned): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [attr, section, leaf] of PREF_ATTRS) {
    const value = attrValue(prefs[section]?.[leaf]);
    if (value !== null) out[attr] = value;
  }
  return out;
}

/** "light" | "dark" for an appearance theme ("system" follows the OS). */
export function resolveTheme(theme: unknown, systemDark: boolean): "light" | "dark" {
  if (theme === "dark") return "dark";
  if (theme === "light") return "light";
  return systemDark ? "dark" : "light";
}

/** Writes the attributes (and nothing else) on `root`; returns the ones that changed. */
export function applyPrefAttributes(root: Pick<Element, "getAttribute" | "setAttribute">, prefs: Sectioned): string[] {
  const changed: string[] = [];
  for (const [attr, value] of Object.entries(prefAttributes(prefs))) {
    if (root.getAttribute(attr) === value) continue;
    root.setAttribute(attr, value);
    changed.push(attr);
  }
  return changed;
}

/** The browser form: `<html>` attributes from the prefs. The theme is next-themes' job once React runs. */
export function applyPrefsToDocument(prefs: Sectioned): void {
  if (typeof document === "undefined") return;
  applyPrefAttributes(document.documentElement, prefs);
}
