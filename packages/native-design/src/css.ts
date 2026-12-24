/** Reads the custom properties of apps/web/app/globals.css: light, dark, increased contrast and the board themes. */
import { parseCss, type Rgba } from "./color";

type Vars = Record<string, string>;
export type WebTokens = { light: Vars; dark: Vars; lightHighContrast: Vars; darkHighContrast: Vars; boardThemes: Record<string, Vars> };

type Block = { selector: string; body: string };

/** Top-level blocks of a style sheet; comments removed, nesting kept inside `body`. */
function blocks(css: string): Block[] {
  const s = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Block[] = [];
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "{" && depth++ === 0) open = i;
    else if (s[i] === "}" && --depth === 0) {
      out.push({ selector: s.slice(start, open).split(";").at(-1)!.trim(), body: s.slice(open + 1, i) });
      start = i + 1;
    }
  }
  return out;
}

function vars(body: string): Vars {
  const out: Vars = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

export function parseWebTokens(css: string): WebTokens {
  const top = blocks(css);
  const pick = (list: Block[], selector: string) => Object.assign({}, ...list.filter((b) => b.selector === selector).map((b) => vars(b.body))) as Vars;
  const contrast = top.filter((b) => b.selector === "@media (prefers-contrast: more)").flatMap((b) => blocks(b.body));
  const boardThemes: Record<string, Vars> = {};
  for (const b of top) {
    const m = /^html\[data-board-theme="(\w+)"\]$/.exec(b.selector);
    if (m) boardThemes[m[1]!] = vars(b.body);
  }
  return { light: pick(top, ":root"), dark: pick(top, ".dark"), lightHighContrast: pick(contrast, ":root"), darkHighContrast: pick(contrast, ".dark"), boardThemes };
}

/** The colour of a property in the given cascade, last layer wins; var() is followed. */
export function resolveColor(name: string, ...layers: Vars[]): Rgba {
  const get = (n: string): string => {
    const v = layers.filter((l) => n in l).at(-1)?.[n];
    if (v === undefined) throw new Error(`${n} is not in globals.css`);
    return v.replace(/var\((--[\w-]+)\)/g, (_, inner: string) => get(inner));
  };
  return parseCss(get(name));
}
