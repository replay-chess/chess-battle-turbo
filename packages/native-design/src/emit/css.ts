/** Custom properties for the published design system page. */
import { cssColor, parseToken } from "../color";
import type { Fonts } from "../fonts";
import type { Tokens } from "../tokens";
import { HEADER, num } from "./common";

const kebab = (n: string) => n.replace(/([A-Z])/g, "-$1").replace(/([a-z])(\d)/g, "$1-$2").toLowerCase();
const css = (token: string) => cssColor(parseToken(token));

export function previewCss(t: Tokens, fonts: Fonts): string {
  const colors = (pick: "light" | "dark" | "lightHighContrast" | "darkHighContrast") =>
    Object.entries(t.color).flatMap(([n, c]) => (c[pick] ? [`--rc-${kebab(n)}: ${css(c[pick])};`] : []));
  const board = (dark: boolean) => [
    ...Object.entries(t.board.colors).map(([n, c]) => `--rc-board-${kebab(n)}: ${css(dark ? c.dark : c.light)};`),
    ...Object.entries(t.board.highlights).map(([n, c]) => `--rc-highlight-${n}: ${css(dark ? c.dark : c.light)};`),
    ...Object.entries(t.elevation).map(([n, e]) => `--rc-shadow-${n}: 0 ${e.y}px ${e.blur}px rgba(0, 0, 0, ${dark ? e.dark : e.light});`),
  ];
  const stack = { sans: "system-ui, sans-serif", mono: "ui-monospace, monospace", serif: "Georgia, serif" };
  const fixed = [
    ...Object.entries(fonts.families).map(([role, f]) => `--rc-font-${role}: "${f.family}", ${stack[role as keyof typeof stack]};`),
    ...t.spacing.steps.map((s) => `--rc-space-${s}: ${s}px;`),
    ...Object.entries(t.spacing.named).map(([n, s]) => `--rc-space-${kebab(n)}: ${s.value}px;`),
    ...Object.entries(t.radius).map(([n, r]) => `--rc-radius-${kebab(n)}: ${r.value}px;`),
    ...Object.entries(t.stroke).map(([n, s]) => `--rc-stroke-${kebab(n)}: ${s.value}px;`),
    ...Object.entries(t.opacity).map(([n, o]) => `--rc-opacity-${kebab(n)}: ${o.value};`),
    ...Object.entries(t.size).flatMap(([n, s]) => ("value" in s ? [`--rc-size-${kebab(n)}: ${s.value}px;`] : [`--rc-size-${kebab(n)}: ${s.ios}px;`, `--rc-size-${kebab(n)}-android: ${s.android}px;`])),
    ...Object.entries(t.motion.curves).map(([n, c]) => `--rc-curve-${kebab(n)}: cubic-bezier(${c.bezier.map(num).join(", ")});`),
    ...Object.entries(t.motion.tokens).map(([n, m]) => `--rc-motion-${kebab(n)}: ${m.ms}ms;`),
    ...Object.entries(t.layer).map(([n, l]) => `--rc-layer-${n}: ${l.value};`),
    ...Object.entries(t.board.badges).map(([n, b]) => `--rc-grade-${n}: ${css(b.color)};`),
    ...Object.entries(t.board.arrows.lines).map(([n, c]) => `--rc-arrow-${n}: ${css(c)};`),
  ];
  const block = (selector: string, body: string[], indent = "") => `${indent}${selector} {\n${body.map((l) => `${indent}  ${l}`).join("\n")}\n${indent}}\n`;
  const themes = Object.entries(t.board.themes).map(([n, b]) =>
    block(`[data-board-theme="${n}"]`, [
      `--rc-square-light: linear-gradient(135deg, ${css(b.light.edge)} 0%, ${css(b.light.centre)} 50%, ${css(b.light.edge)} 100%);`,
      `--rc-square-dark: linear-gradient(135deg, ${css(b.dark.edge)} 0%, ${css(b.dark.centre)} 50%, ${css(b.dark.edge)} 100%);`,
      `--rc-coord-on-light: ${css(b.coordOnLight)};`,
      `--rc-coord-on-dark: ${css(b.coordOnDark)};`,
      `--rc-last-move-on-light: ${css(b.lastMoveOnLight.light)};`,
      `--rc-last-move-on-dark: ${css(b.lastMoveOnDark.light)};`,
    ]),
  );
  const darkLast = Object.entries(t.board.themes)
    .filter(([, b]) => b.lastMoveOnDark.dark !== b.lastMoveOnDark.light)
    .map(([n, b]) => [n, css(b.lastMoveOnDark.dark)] as const);
  const type = Object.entries(t.typography.styles).map(([n, s]) =>
    block(`.rc-type-${kebab(n)}`, [
      `font: ${s.weight} ${s.fluid ? `clamp(${s.fluid.min}px, ${num(s.fluid.ofHeight * 100)}vh, ${s.fluid.max}px)` : `${num(s.size)}px`}/${num(s.line)} var(--rc-font-${s.font});`,
      ...(s.tracking ? [`letter-spacing: ${num(s.tracking)}em;`] : []),
      ...(s.uppercase ? ["text-transform: uppercase;"] : []),
      ...(s.tabular ? ["font-variant-numeric: tabular-nums;"] : []),
    ]),
  );
  const dark = [...colors("dark"), ...board(true)];
  return [
    `/* ${HEADER} */\n`,
    block(":root", [...colors("light"), ...board(false), ...fixed]),
    `@media (prefers-color-scheme: dark) {\n${block(':root:not([data-theme="light"])', dark, "  ")}}\n`,
    block(':root[data-theme="dark"]', dark),
    `@media (prefers-contrast: more) {\n${block(":root", colors("lightHighContrast"), "  ")}${block(':root[data-theme="dark"]', colors("darkHighContrast"), "  ")}}\n`,
    `@media (prefers-contrast: more) and (prefers-color-scheme: dark) {\n${block(':root:not([data-theme="light"])', colors("darkHighContrast"), "  ")}}\n`,
    ...themes,
    ...darkLast.map(([n, v]) => block(`:root[data-theme="dark"] [data-board-theme="${n}"]`, [`--rc-last-move-on-dark: ${v};`])),
    `@media (prefers-color-scheme: dark) {\n${darkLast.map(([n, v]) => block(`:root:not([data-theme="light"]) [data-board-theme="${n}"]`, [`--rc-last-move-on-dark: ${v};`], "  ")).join("")}}\n`,
    ...type,
  ].join("\n");
}
