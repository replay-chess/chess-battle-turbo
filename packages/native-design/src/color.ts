/** Colour parsing, conversion to 8-bit sRGB, compositing and WCAG contrast. */

/** r, g, b are 0-255 integers; a is 0-1. */
export type Rgba = { r: number; g: number; b: number; a: number };

const TOKEN = /^#([0-9A-F]{6})(?: @ (0|1|0?\.\d{1,3}|0\.\d{1,3}))?$/;

/** Parses the token format: "#RRGGBB" or "#RRGGBB @ 0.62". */
export function parseToken(value: string): Rgba {
  const m = TOKEN.exec(value);
  if (!m) throw new Error(`not a colour token: "${value}" (use "#RRGGBB" or "#RRGGBB @ 0.62", upper case)`);
  const n = Number.parseInt(m[1]!, 16);
  return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: m[2] === undefined ? 1 : Number(m[2]) };
}

export const isToken = (value: string): boolean => TOKEN.test(value);

const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");
export const rgbHex = (c: Rgba): string => hex2(c.r) + hex2(c.g) + hex2(c.b);
/** AARRGGBB, for Kotlin and Android resources. */
export const argbHex = (c: Rgba): string => hex2(Math.round(c.a * 255)) + rgbHex(c);
export const cssColor = (c: Rgba): string => (c.a === 1 ? `#${rgbHex(c).toLowerCase()}` : `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})`);

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const encode = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

/** oklch to sRGB, clipped to the gamut (what browsers show for the board amber). */
export function oklch(l: number, c: number, hDeg: number, a = 1): Rgba {
  const h = (hDeg * Math.PI) / 180;
  const A = c * Math.cos(h);
  const B = c * Math.sin(h);
  const L = (l + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const M = (l - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const S = (l - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const to8 = (x: number) => Math.round(encode(clamp01(x)) * 255);
  return {
    r: to8(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    g: to8(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    b: to8(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
    a,
  };
}

/** Parses the CSS forms globals.css uses: hex, rgb(a), oklch and color-mix(in srgb, X n%, transparent). */
export function parseCss(input: string): Rgba {
  const s = input.trim().toLowerCase();
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (m) {
    const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
    const n = Number.parseInt(h, 16);
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/.exec(s);
  if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1) };
  m = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+)(%?))?\s*\)$/.exec(s);
  if (m) return oklch(Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1));
  m = /^color-mix\(\s*in srgb\s*,\s*(.+?)\s+([\d.]+)%\s*,\s*transparent\s*\)$/.exec(s);
  if (m) {
    const c = parseCss(m[1]!);
    return { ...c, a: Math.round(c.a * Number(m[2]) * 10) / 1000 };
  }
  throw new Error(`cannot parse CSS colour "${input}"`);
}

export const sameColor = (a: Rgba, b: Rgba): boolean => a.r === b.r && a.g === b.g && a.b === b.b && Math.abs(a.a - b.a) < 0.0005;

/** `top` over an opaque `bottom`, unrounded so contrast is exact. */
export function over(top: Rgba, bottom: Rgba): Rgba {
  const mix = (t: number, b: number) => t * top.a + b * (1 - top.a);
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: 1 };
}

function luminance(c: Rgba): number {
  const f = (v: number) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

/** WCAG contrast of `fg` (may be translucent) on an opaque `bg`. */
export function contrast(fg: Rgba, bg: Rgba): number {
  const a = luminance(over(fg, bg));
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
