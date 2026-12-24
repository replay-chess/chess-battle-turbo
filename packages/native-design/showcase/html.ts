/** Small helpers for the page's HTML. */
import type { Weight } from "../src/icons";
import { WEIGHTS, type IconMap } from "../src/icons";

export const esc = (s: string): string => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** The inline Markdown of README.md: **bold**, `code` and links to places in the file. */
export const inline = (s: string): string =>
  esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

/** <svg> with the path data of an icon, which is once on the page as a symbol. */
export function iconFactory(map: IconMap) {
  return (name: string, size: number, weight?: Weight): string => {
    const icon = map.icons[name];
    if (!icon) throw new Error(`showcase: no icon called ${name}`);
    const w = weight && icon.weights.includes(weight) ? weight : icon.weights[0]!;
    return `<svg class="i" width="${size}" height="${size}" stroke-width="${WEIGHTS[w]}" aria-hidden="true"><use href="#i-${icon.file.replace(/^.*\/|\.svg$/g, "")}"/></svg>`;
  };
}
export type IconFn = ReturnType<typeof iconFactory>;
