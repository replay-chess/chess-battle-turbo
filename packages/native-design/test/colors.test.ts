import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { contrast, parseCss, parseToken, sameColor, type Rgba } from "../src/color";
import { parseWebTokens, resolveColor } from "../src/css";
import { REPO } from "../src/paths";
import { loadTokens } from "../src/tokens";

const t = loadTokens();
const web = parseWebTokens(readFileSync(path.join(REPO, "apps/web/app/globals.css"), "utf8"));
const layers = { light: [web.light], dark: [web.light, web.dark], lightHighContrast: [web.light, web.lightHighContrast], darkHighContrast: [web.light, web.dark, web.darkHighContrast] };
type Mode = keyof typeof layers;

const show = (c: Rgba) => `rgba(${c.r},${c.g},${c.b},${c.a})`;
function same(token: string, css: Rgba, what: string) {
  const c = parseToken(token);
  assert.ok(sameColor(c, css), `${what}: tokens.json has ${show(c)}, globals.css has ${show(css)}`);
}
const webColor = (name: string, mode: Mode) => resolveColor(name, ...layers[mode]);

test("the CSS reader found every block", () => {
  assert.ok(Object.keys(web.light).length > 80);
  assert.ok(Object.keys(web.dark).length > 60);
  assert.deepEqual(Object.keys(web.boardThemes).sort(), ["contrast", "sage", "walnut"]);
  assert.deepEqual(Object.keys(web.lightHighContrast), ["--cb-border"]);
});

test("oklch and color-mix convert to known values", () => {
  assert.equal(show(parseCss("oklch(0.922 0 0)")), "rgba(229,229,229,1)");
  assert.equal(show(parseCss("oklch(0.879 0.169 91.605 / 0.3)")), "rgba(255,210,48,0.3)");
  assert.equal(show(parseCss("color-mix(in srgb, #b45309 25%, transparent)")), "rgba(180,83,9,0.25)");
  assert.throws(() => parseCss("hsl(0 0% 0%)"));
});

test("light and dark colours equal globals.css", () => {
  let checked = 0;
  for (const [name, c] of Object.entries(t.color)) {
    if (!c.web) continue;
    for (const mode of ["light", "dark"] as const) {
      same(c[mode], webColor(c.web, mode), `${name} ${mode}`);
      checked++;
    }
  }
  assert.ok(checked >= 80, `only ${checked} compared`);
});

test("every --cb colour of the web is ported or listed here as left out", () => {
  const ported = new Set(Object.values(t.color).map((c) => c.web));
  const leftOut = /^--cb-(bg-pure|grid-line|gradient-from|overlay-scrim|defeat-.*|draw-.*|result-.*|shadow-.*|z-.*)$/;
  assert.deepEqual(Object.keys(web.light).filter((n) => n.startsWith("--cb-") && !ported.has(n) && !leftOut.test(n)), []);
});

test("increased contrast: border as on the web, textSoft becomes text", () => {
  same(t.color.border!.lightHighContrast!, webColor("--cb-border", "lightHighContrast"), "border light");
  same(t.color.border!.darkHighContrast!, webColor("--cb-border", "darkHighContrast"), "border dark");
  assert.equal(t.color.textSoft!.lightHighContrast, t.color.text!.light);
  assert.equal(t.color.textSoft!.darkHighContrast, t.color.text!.dark);
});

test("colours made from another colour keep its hue", () => {
  const from: Record<string, [string, number]> = {
    accentDisabled: ["accent", 0.35], accentTint: ["accent", 0.04], accentSelection: ["accent", 0.14], accentArea: ["accent", 0.12], accentGlow: ["accent", 0.18], toastTimer: ["accent", 0.5],
    goodBorder: ["good", 0.45], warnBorder: ["warn", 0.45], badBorder: ["bad", 0.45],
    reviewGoodFill: ["good", 0.07], reviewGoodBorder: ["good", 0.3], reviewBadFill: ["bad", 0.06], reviewBadBorder: ["bad", 0.3], pressedOverlay: ["text", 0.08],
  };
  for (const [name, [base, a]] of Object.entries(from))
    for (const mode of ["light", "dark"] as const) assert.deepEqual(parseToken(t.color[name]![mode]), { ...parseToken(t.color[base]![mode]), a }, `${name} ${mode}`);
});

test("board themes, marks, highlights, arrows and badges equal globals.css", () => {
  for (const [id, theme] of Object.entries(t.board.themes)) {
    for (const mode of ["light", "dark"] as const) {
      const css = (n: string) => resolveColor(n, ...layers[mode], ...(theme.web === ":root" ? [] : [web.boardThemes[theme.web]!]));
      same(theme.light.edge, css("--board-light-edge"), `${id} light edge`);
      same(theme.light.centre, css("--board-light-center"), `${id} light centre`);
      same(theme.dark.edge, css("--board-dark-edge"), `${id} dark edge`);
      same(theme.dark.centre, css("--board-dark-center"), `${id} dark centre`);
      same(theme.coordOnLight, css("--board-coordinate-light"), `${id} coordinate on light`);
      same(theme.coordOnDark, css("--board-coordinate-dark"), `${id} coordinate on dark`);
      same(theme.lastMoveOnLight[mode], css("--board-last-move"), `${id} last move on light, ${mode}`);
      same(theme.lastMoveOnDark[mode], css("--board-last-move-dark"), `${id} last move on dark, ${mode}`);
    }
  }
  assert.deepEqual(new Set(Object.keys(web.boardThemes)), new Set(Object.values(t.board.themes).map((x) => x.web).filter((x) => x !== ":root")));
  for (const mode of ["light", "dark"] as const) {
    for (const [n, c] of [...Object.entries(t.board.colors), ...Object.entries(t.board.highlights)]) if (c.web) same(c[mode], webColor(c.web, mode), `${n} ${mode}`);
    for (const [n, c] of Object.entries(t.board.arrows.lines)) same(c, webColor(`--pv-${n.slice(2)}`, mode), n);
    for (const [n, b] of Object.entries(t.board.badges)) same(b.color, webColor(b.web, mode), n);
  }
});

test("shadows, layers, the curve and the dim equal globals.css", () => {
  for (const [n, e] of Object.entries(t.elevation)) {
    if (n === "promotion") continue; // --shadow-promo, in @theme
    assert.equal(web.light[`--cb-shadow-${n}`]!.replace("0.10", "0.1"), `0 ${e.y}px ${e.blur}px rgba(0,0,0,${e.light})`);
    assert.equal(web.dark[`--cb-shadow-${n}`], `0 ${e.y}px ${e.blur}px rgba(0,0,0,${e.dark})`);
  }
  for (const [n, l] of Object.entries(t.layer)) assert.equal(web.light[`--cb-z-${n}`], String(l.value));
  const css = readFileSync(path.join(REPO, "apps/web/app/globals.css"), "utf8");
  assert.ok(css.includes(`--ease-rc: cubic-bezier(${t.motion.curves.rc!.bezier.join(", ")})`));
  assert.ok(css.includes(`--shadow-promo: 0 ${t.elevation.promotion!.y}px ${t.elevation.promotion!.blur}px rgba(0,0,0,${t.elevation.promotion!.light})`));
  const dim = t.board.geometry.dimInDark!;
  assert.ok("value" in dim && css.includes(`--board-dim: ${dim.value}`));
});

test("contrast rules of the spec, 2.4", () => {
  const on = (fg: string, bg: string, mode: "light" | "dark") => contrast(parseToken(t.color[fg]![mode]), parseToken(t.color[bg]![mode]));
  const table: Record<string, [number, number]> = {
    text: [16.5, 21], textSoft: [6.1, 7.85], textSecondary: [4.7, 5.28], borderInput: [3.32, 3.66], good: [5.7, 8.47], warn: [5.62, 8.54], bad: [5.95, 7.18],
  };
  for (const [name, want] of Object.entries(table))
    for (const [i, mode] of (["light", "dark"] as const).entries()) assert.ok(Math.abs(on(name, "bg", mode) - want[i]!) < 0.06, `${name} ${mode}: ${on(name, "bg", mode).toFixed(2)}, the spec says ${want[i]}`);
  for (const mode of ["light", "dark"] as const) {
    for (const fg of ["text", "textSoft", "textSecondary", "good", "warn", "bad"]) assert.ok(on(fg, "bg", mode) >= 4.5, `${fg} on bg, ${mode}`);
    for (const fg of ["text", "textSoft"]) for (const bg of ["surface", "fill"]) assert.ok(on(fg, bg, mode) >= 4.5, `${fg} on ${bg}, ${mode}`);
    for (const tone of ["good", "warn", "bad"]) assert.ok(on(tone, `${tone}Background`, mode) >= 4.5, `${tone} on its background, ${mode}`);
    for (const [fg, bg] of [["onAccent", "accent"], ["onAccent", "accentPressed"], ["onDanger", "danger"], ["onDanger", "dangerPressed"], ["onStatus", "warn"], ["onStatus", "bad"]] as const) assert.ok(on(fg, bg, mode) >= 4.5, `${fg} on ${bg}, ${mode}`);
    assert.ok(on("borderInput", "bg", mode) >= 3);
    assert.ok(on("focusRing", "bg", mode) >= 3);
    // Decoration only. If one of these starts to pass, the usage notes must change.
    for (const fg of ["textMuted", "textDisabled", "textFaint"]) assert.ok(on(fg, "bg", mode) < 4.5);
  }
});

test("the one badge drawn in code is readable", () => {
  for (const [n, b] of Object.entries(t.board.badges)) if (b.glyph) assert.ok(contrast(parseToken(t.board.badgeGlyphColor), parseToken(b.color)) >= 3, n);
});
