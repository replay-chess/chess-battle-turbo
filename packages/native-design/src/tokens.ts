/** tokens/tokens.json, checked with zod. A wrong key, a missing usage note or a bad colour stops the build. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isToken } from "./color";
import { ROOT } from "./paths";

const color = z.string().refine(isToken, { error: 'use "#RRGGBB" or "#RRGGBB @ 0.62", upper case' });
const usage = z.string().min(3);
const name = z.string().regex(/^[a-z][A-Za-z0-9]*$/, "camelCase");
const record = <T extends z.ZodType>(value: T) => z.record(name, value);
const origin = { web: z.string().startsWith("--").optional(), source: z.string().optional() };
const hasOrigin = (t: { web?: string; source?: string }) => (t.web === undefined) !== (t.source === undefined);
const ORIGIN = { error: "give either web (a globals.css property) or source" };

const themed = z.strictObject({ ...origin, light: color, dark: color, usage }).refine(hasOrigin, ORIGIN);
const number = z.strictObject({ value: z.number(), usage });
const sized = z.union([number, z.strictObject({ ios: z.number(), android: z.number(), usage })]);
const pair = z.strictObject({ light: color, dark: color });
const gradient = z.strictObject({ edge: color, centre: color });
const inset = z.strictObject({ x: z.number(), y: z.number(), blur: z.number(), color });
const clamp = { min: z.number(), fraction: z.number(), max: z.number() };
const file = z.string().regex(/^[a-z][a-z0-9_]*$/);

export const HAPTICS_IOS = ["selection", "success", "warning", "error", "impactLight", "impactMedium", "impactRigid", "impactSoft"] as const;
export const TEXT_STYLES_IOS = ["largeTitle", "title2", "body", "footnote", "caption", "caption2"] as const;

export const tokensSchema = z.strictObject({
  about: z.string(),
  color: record(
    z
      .strictObject({
        group: z.enum(["surface", "text", "line", "accent", "status", "overlay", "meaning"]),
        ...origin,
        light: color,
        dark: color,
        lightHighContrast: color.optional(),
        darkHighContrast: color.optional(),
        usage,
      })
      .refine(hasOrigin, ORIGIN),
  ),
  typography: z.strictObject({
    rules: z.strictObject({
      referenceHeight: z.number(),
      chromeMaxScale: z.number(),
      boldTextWeights: z.record(z.enum(["sans", "mono", "serif"]), z.record(z.string(), z.number())),
      usage,
    }),
    styles: record(
      z.strictObject({
        font: z.enum(["sans", "mono", "serif"]),
        weight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700)]),
        size: z.number(),
        fluid: z.strictObject({ min: z.number(), ofHeight: z.number(), max: z.number() }).optional(),
        line: z.number(),
        tracking: z.number(),
        relativeTo: z.enum(TEXT_STYLES_IOS),
        tabular: z.boolean().optional(),
        uppercase: z.boolean().optional(),
        capped: z.boolean().optional(),
        usage,
      }),
    ),
  }),
  spacing: z.strictObject({ steps: z.array(z.number().int()), named: record(number) }),
  radius: record(number),
  stroke: record(number),
  elevation: record(z.strictObject({ y: z.number(), blur: z.number(), light: z.number(), dark: z.number(), usage })),
  opacity: record(number),
  size: record(sized),
  motion: z.strictObject({
    curves: record(z.strictObject({ bezier: z.tuple([z.number(), z.number(), z.number(), z.number()]), usage })),
    reducedFadeMs: z.number(),
    reducedRule: z.string(),
    tokens: record(
      z.strictObject({
        ms: z.number(),
        curve: z.string(),
        loop: z.boolean().optional(),
        repeat: z.number().int().optional(),
        delayMs: z.number().optional(),
        staggerMs: z.number().optional(),
        from: z.strictObject({ opacity: z.number().optional(), x: z.number().optional(), y: z.number().optional(), scale: z.number().optional() }).optional(),
        reduced: z.enum(["instant", "fade", "still", "hidden"]),
        usage,
      }),
    ),
  }),
  haptics: record(
    z.strictObject({
      ios: z.enum(HAPTICS_IOS),
      android: z.string().regex(/^[A-Z_]+$/),
      androidMinApi: z.number().int().optional(),
      androidFallback: z.string().regex(/^[A-Z_]+$/).optional(),
      androidRepeat: z.number().int().optional(),
      androidGapMs: z.number().int().optional(),
      usage,
    }).refine((h) => (h.androidMinApi === undefined) === (h.androidFallback === undefined), { error: "androidMinApi needs androidFallback" }),
  ),
  board: z.strictObject({
    themes: record(
      z.strictObject({ label: z.string(), web: z.string(), light: gradient, dark: gradient, coordOnLight: color, coordOnDark: color, lastMoveOnLight: pair, lastMoveOnDark: pair, usage }),
    ),
    defaultTheme: z.string(),
    gradientUsage: usage,
    bevel: z.strictObject({ light: z.array(inset), dark: z.array(inset), usage }),
    colors: record(themed),
    checkGlow: z.strictObject({ stops: z.array(z.strictObject({ at: z.number(), color })), usage }),
    highlights: record(themed),
    arrows: z.strictObject({
      space: z.number(), shaft: z.number(), startInset: z.number(), tipInset: z.number(), headLength: z.number(), headHalfWidth: z.number(),
      shaftOpacity: z.number(), headOpacity: z.number(),
      lines: record(color),
      named: record(z.string()),
      usage,
    }),
    coordinates: z.strictObject({ font: z.literal("mono"), weight: z.literal(500), size: z.strictObject(clamp), inset: z.number(), outsideRankEm: z.number(), outsideFileEm: z.number(), outsideMargin: z.number(), usage }),
    geometry: record(z.union([number, z.strictObject({ ...clamp, usage })])),
    pieceShadows: record(z.strictObject({ y: z.number(), sigma: z.number(), color, usage })),
    badges: record(z.strictObject({ label: z.string(), file: file.optional(), glyph: z.string().optional(), color, web: z.string().startsWith("--"), usage }).refine((b) => (b.file === undefined) !== (b.glyph === undefined), { error: "file or glyph" })),
    badgeGlyphColor: color,
    endBadges: record(z.strictObject({ label: z.string(), file, byKing: z.boolean(), usage })),
    layers: z.array(name),
    layersUsage: usage,
  }),
  avatar: z.strictObject({ gradients: z.array(z.tuple([color, color])), initialSizes: z.record(z.string(), z.number()), usage }),
  layer: record(number),
});

export type Tokens = z.infer<typeof tokensSchema>;
export type TypeStyle = Tokens["typography"]["styles"][string];

export function loadTokens(file = path.join(ROOT, "tokens/tokens.json")): Tokens {
  const text = readFileSync(file, "utf8");
  // JSON.parse keeps the last of two equal keys without a word, so look for them in the text first.
  const twice = duplicateKeys(text);
  if (twice.length) throw new Error(`tokens.json: duplicate names: ${twice.join(", ")}`);
  const parsed = tokensSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`tokens.json: ${z.prettifyError(parsed.error)}`);
  const t = parsed.data;
  for (const [id, m] of Object.entries(t.motion.tokens)) if (!t.motion.curves[m.curve]) throw new Error(`tokens.json: motion.${id} names an unknown curve "${m.curve}"`);
  for (const [c, line] of Object.entries(t.board.arrows.named)) if (!t.board.arrows.lines[line]) throw new Error(`tokens.json: arrow colour ${c} names an unknown line "${line}"`);
  if (!t.board.themes[t.board.defaultTheme]) throw new Error("tokens.json: board.defaultTheme is not a theme");
  return t;
}

/** Keys written twice in one JSON object, as "path.key". */
export function duplicateKeys(json: string): string[] {
  const out: string[] = [];
  const stack: { path: string; keys: Set<string> | null; key: string }[] = [];
  const re = /"((?:[^"\\]|\\.)*)"(\s*:)?|[{}[\]]/g;
  for (const m of json.matchAll(re)) {
    const top = stack.at(-1);
    if (m[0] === "{" || m[0] === "[") stack.push({ path: top ? [top.path, top.key].filter(Boolean).join(".") : "", keys: m[0] === "{" ? new Set() : null, key: "" });
    else if (m[0] === "}" || m[0] === "]") stack.pop();
    else if (m[2] && top?.keys) {
      if (top.keys.has(m[1]!)) out.push([top.path, m[1]].filter(Boolean).join("."));
      top.keys.add(m[1]!);
      top.key = m[1]!;
    }
  }
  return out;
}
