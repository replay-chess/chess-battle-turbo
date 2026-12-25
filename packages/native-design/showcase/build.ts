/**
 * The design system as one web page, drawn from the token files. Run: pnpm --filter @repo/native-design showcase
 *
 * Writes ~/.config/replay-chess/build/native/showcase/site (index.html opens from disk) and publish.json beside it, the
 * list of files for the artifact. Give a folder as argument to write somewhere else.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { loadArt, loadSounds, PIECES } from "../src/assets";
import { badgePictures } from "../src/badges";
import { loadBrand } from "../src/brand";
import { cssColor, parseToken } from "../src/color";
import { loadFonts } from "../src/fonts";
import { loadIconMap } from "../src/icons";
import { previewCss } from "../src/emit/css";
import { REPO, ROOT } from "../src/paths";
import { loadTokens } from "../src/tokens";
import { tokenCalls } from "./calls";
import { specimens } from "./components";
import { iconFactory } from "./html";
import * as sections from "./sections";
import type { Context, Wave } from "./sections";

const HERE = path.join(ROOT, "showcase");
const MADE = path.join(homedir(), ".config/replay-chess/build/native");
const OUT = process.argv[2] ?? path.join(MADE, "showcase");
const SITE = path.join(OUT, "site");
const TITLE = "ReplayChess design system";
const ABOUT = "The design system of the ReplayChess apps for iPhone, iPad and Android. Look up colours, type, spacing, icons, chess pieces, move badges, components, 3D art, motion and sounds, in light and dark, and copy the call for each token in Swift or Kotlin. Near-black, ivory and brass with a large playable chess board on top. Also called the ReplayChess style guide or token reference.";

const text = (file: string) => readFileSync(file, "utf8");
const out = (file: string) => {
  const at = path.join(SITE, file);
  mkdirSync(path.dirname(at), { recursive: true });
  return at;
};
const copy = (from: string, to: string) => cpSync(from, out(to));

const t = loadTokens();
const fonts = loadFonts();
const icons = loadIconMap();
const brand = loadBrand();
const artList = loadArt();
const soundList = loadSounds();
const icon = iconFactory(icons);

rmSync(SITE, { recursive: true, force: true });
mkdirSync(SITE, { recursive: true });

/* The owner's own files, byte for byte. */
for (const p of PIECES) copy(path.join(ROOT, `pieces/png/${p.toLowerCase()}.png`), `pieces/${p.toLowerCase()}.png`);
for (const b of badgePictures(t)) writeFileSync(out(`badges/${b.file}.svg`), b.source);
for (const f of Object.values(fonts.families).flatMap((x) => x.faces)) copy(path.join(ROOT, "fonts", f.file), `fonts/${f.file}`);
for (const m of Object.values(brand.marks)) for (const f of typeof m.files === "string" ? [] : Object.values(m.files)) copy(path.join(ROOT, "brand", f), `brand/${f}`);
for (const f of Object.values(soundList.sounds).flatMap((s) => s.files)) copy(path.join(ROOT, "sounds/wav", `${f}.wav`), `sounds/${f}.wav`);

/* The app icon, with the corner mask of each system. */
const ICONS = path.join(MADE, "assets/app-icon");
/** Apple's continuous corner, with the control points that UIKit uses, or a circle. */
const mask = (size: number, round = false) => {
  const r = size * 0.2237;
  const near = [1.52866498, 1.08849296, 0.86840694, 0.63149379, 0.37282383, 0.16905956, 0.07491139].map((k) => k * r);
  const [a, b, c, d, e, f, g] = near as [number, number, number, number, number, number, number];
  /** One corner after a turn: from the side before it to the side after it. */
  const corner = (x: number, y: number, ux: number, uy: number, vx: number, vy: number) => {
    const p = (along: number, down: number) => `${(x - ux * along + vx * down).toFixed(3)} ${(y - uy * along + vy * down).toFixed(3)}`;
    return `L${p(a, 0)}C${p(b, 0)} ${p(c, 0)} ${p(d, g)}C${p(e, f)} ${p(f, e)} ${p(g, d)}C${p(0, c)} ${p(0, b)} ${p(0, a)}`;
  };
  const path = `M${a} 0${corner(size, 0, 1, 0, 0, 1)}${corner(size, size, 0, 1, -1, 0)}${corner(0, size, -1, 0, 0, -1)}${corner(0, 0, 0, -1, 1, 0)}Z`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${round ? `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/>` : `<path d="${path}"/>`}</svg>`);
};
async function appIcon(from: Buffer | string, id: string, sizes: [name: string, pixels: number][], round = false): Promise<void> {
  for (const [name, px] of sizes) {
    const cut = await sharp(mask(px * 4, round)).resize(px, px).png().toBuffer();
    await sharp(from).resize(px, px, { kernel: "lanczos3" }).ensureAlpha().composite([{ input: cut, blend: "dest-in" }]).webp({ quality: 92, alphaQuality: 100, smartSubsample: true }).toFile(out(`brand/${id}-${name}.webp`));
  }
}
const appIcons = [
  { id: "light", label: "Light", note: "Near-black with soft light", file: "ios/AppIcon.appiconset/AppIcon-light.png" },
  { id: "dark", label: "Dark", note: "Pure black", file: "ios/AppIcon.appiconset/AppIcon-dark.png" },
  { id: "tinted", label: "Tinted", note: "Grey, coloured by iOS", file: "ios/AppIcon.appiconset/AppIcon-tinted.png" },
  { id: "paper", label: "Paper", note: "An alternative, not used", file: "ios/alternative-paper/AppIcon-paper.png" },
];
const real = [60, 40, 29].flatMap((s) => [2, 3].map((k): [string, number] => [`${s}@${k}x`, s * k]));
for (const a of appIcons) await appIcon(path.join(ICONS, a.file), `icon-${a.id}`, [["640", 640], ...(a.id === "light" || a.id === "dark" ? real : [])]);
{
  // An adaptive icon is 108 wide and the launcher shows the middle 72.
  const layer = (n: string) => path.join(ICONS, `android/res/mipmap-xxxhdpi/ic_launcher_${n}.png`);
  const whole = await sharp(layer("background")).composite([{ input: layer("foreground") }]).png().toBuffer();
  const side = (await sharp(whole).metadata()).width!;
  const shown = await sharp(whole).extract({ left: side / 6, top: side / 6, width: (side * 2) / 3, height: (side * 2) / 3 }).png().toBuffer();
  await appIcon(shown, "android", [["48@2x", 96], ["48@3x", 144]], true);
}

/* 3D art: whatever is rendered so far. */
const FINAL = path.join(MADE, "art/final");
const rendered = new Set(existsSync(FINAL) ? readdirSync(FINAL) : []);
// "milestone-locked" shows the picture of ms-podium-locked, so the gallery does not repeat it.
const art = Object.entries(artList.art).filter(([id]) => id !== "milestone-locked").map(([id, a]) => ({ id, usage: a.usage, size: a.size, ready: ["light", "dark"].every((theme) => rendered.has(`art_${id}_${theme}.png`)) }));
for (const { id } of art.filter((a) => a.ready))
  for (const theme of ["light", "dark"]) await sharp(path.join(FINAL, `art_${id}_${theme}.png`)).resize(960, 960, { kernel: "lanczos3" }).webp({ quality: 86, alphaQuality: 95, smartSubsample: true }).toFile(out(`art/${id}-${theme}.webp`));

/** A picture of the sound: the peak of each of 96 slices. */
function wave(file: string): { seconds: number; path: string } {
  const b = readFileSync(path.join(ROOT, "sounds/wav", `${file}.wav`));
  let at = 12;
  let rate = 0;
  let bits = 0;
  let channels = 1;
  while (at < b.length) {
    const id = b.toString("ascii", at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === "fmt ") [channels, rate, bits] = [b.readUInt16LE(at + 10), b.readUInt32LE(at + 12), b.readUInt16LE(at + 22)];
    if (id === "data") {
      const step = (bits / 8) * channels;
      const count = Math.floor(size / step);
      const read = (i: number) => (bits === 24 ? b.readIntLE(at + 8 + i * step, 3) / 2 ** 23 : b.readInt16LE(at + 8 + i * step) / 2 ** 15);
      const peaks = Array.from({ length: 96 }, (_, s) => {
        let top = 0;
        for (let i = Math.floor((s * count) / 96); i < Math.floor(((s + 1) * count) / 96); i++) top = Math.max(top, Math.abs(read(i)));
        return top;
      });
      const loudest = Math.max(...peaks);
      return { seconds: count / rate, path: peaks.map((p, i) => { const h = Math.max(1, (p / loudest) * 38); return `M${i * 3} ${(20 - h / 2).toFixed(1)}h2v${h.toFixed(1)}h-2z`; }).join("") };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`${file}.wav has no sound data`);
}
const waves = Object.entries(soundList.sounds).map(([id, s]): Wave => ({ id, files: s.files, usage: s.usage, ...wave(s.files[0]!) }));

/* Which components exist in the apps right now. */
const sources = (dir: string, ext: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(ext) && !/test/i.test(f)).map((f) => text(path.join(dir, f))).join("\n") : "");
const swiftCode = sources(path.join(REPO, "apps/ios/Packages/ReplayKit/Sources"), ".swift");
const kotlinCode = sources(path.join(REPO, "apps/android"), ".kt");
const symbol = `<svg width="0" height="0" class="defs" aria-hidden="true">${[...new Set(Object.values(icons.icons).map((i) => i.file))]
  .map((file) => {
    const svg = text(path.join(ROOT, "icons", file));
    const inner = svg.slice(svg.indexOf(">", svg.indexOf("<svg")) + 1, svg.lastIndexOf("</svg>")).replace(/\s*\n\s*/g, "");
    return `<symbol id="i-${path.basename(file, ".svg")}" viewBox="0 0 24 24">${file.startsWith("app/") ? `<g fill="currentColor" stroke="none">${inner}</g>` : inner}</symbol>`;
  })
  .join("")}${["small", "glyph", "mono"]
  .map((id) => {
    const svg = text(path.join(ROOT, "brand", brand.marks[id]!.files as string));
    return `<symbol id="m-${id}" viewBox="${/viewBox="([^"]+)"/.exec(svg)![1]}">${svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>")).replaceAll("#000000", "currentColor").replace(/<!--.*?-->|\s*\n\s*/gs, "")}</symbol>`;
  })
  .join("")}</svg>`;
const mark = (size: number) => `<svg class="mark" width="${size}" height="${size}" aria-hidden="true"><use href="#m-small"/></svg>`;

const readme = text(path.join(ROOT, "README.md"));
const part = (n: number) => readme.split(/^## /m).find((s) => s.startsWith(`${n}. `)) ?? "";
const items = (s: string) => s.slice(s.indexOf("\n")).split(/^(?:\d+\.|-) /m).slice(1).map((x) => x.split(/\n\n|\n---/)[0]!.replace(/\s*\n\s*/g, " ").trim());
const fence = (lang: string, has: string) => [...part(1).matchAll(new RegExp("```" + lang + "\\n([\\s\\S]*?)```", "g"))].map((m) => m[1]!.trim()).find((c) => c.includes(has)) ?? "";
const rules = { principles: items(part(2)), forbidden: items(part(3)), swift: fence("swift", "RCFonts"), kotlin: fence("kotlin", "LocalRcColors") };
if (rules.principles.length < 5 || rules.forbidden.length < 5 || !rules.swift || !rules.kotlin) throw new Error("showcase: README.md no longer has the principles, the rules or the quick start where this script looks");

/* Public views by name; previews and theme plumbing are no components. */
const PLUMBING = /^R[Cc](Theme|ChromeFontScale|Text|Divider|Rule|Dots|Feature|.*(Frame|Title|Content|Style|Region|Group|Window|Preview))$/;
const swiftViews = new Set([...swiftCode.matchAll(/public struct (RC[A-Za-z]+)(?:<[^>]*>)?: [A-Za-z, ]*\bView\b/g)].map((m) => m[1]!));
const kotlinViews = new Set([...kotlinCode.matchAll(/@Composable\s+(?:@\w+[^\n]*\s+)*(?:public )?fun (?:<[^>]+> )?(Rc[A-Za-z]+)\(/g)].map((m) => m[1]!));
const modifiers = new Set([...swiftCode.matchAll(/public func (rc[A-Za-z]+)\b/g)].map((m) => m[1]!));
const shown = specimens(icon, mark).map((s) => ({
  ...s,
  swift: [...s.code.map((n) => `RC${n}`).filter((n) => swiftViews.has(n)), ...(s.modifiers ?? []).filter((n) => modifiers.has(n)).map((n) => `.${n}`)],
  kotlin: s.code.map((n) => `Rc${n}`).filter((n) => kotlinViews.has(n)),
}));
const others = (all: Set<string>, used: string[]) => [...all].filter((n) => !used.includes(n) && !PLUMBING.test(n)).sort();
const alsoBuilt = { swift: others(swiftViews, shown.flatMap((s) => s.swift)), kotlin: others(kotlinViews, shown.flatMap((s) => s.kotlin)) };
const context: Context = {
  t,
  fonts,
  icons,
  icon,
  mark,
  art,
  waves,
  rules,
  appIcons,
  specimens: shown,
  alsoBuilt,
};

const calls = tokenCalls(t, fonts, icons);
const groups = [...new Set(calls.map((c) => c[0]))];
const body = [sections.hero(context), sections.brand(context), sections.colour(context), sections.type(context), sections.space(context), sections.icons(context), sections.board(context), sections.components(context), sections.art(context), sections.motion(context), sections.sounds(context, soundList.opponentGain), sections.code(context, groups), sections.rules(context)]
  .join("\n")
  .replace(/<!--art:([a-z-]+):(light|dark)-->/g, (_, id: string, theme: string) => (art.find((a) => a.id === id)?.ready ? `<img loading="lazy" src="art/${id}-${theme}.webp" width="160" height="160" alt="">` : '<i class="ghosts"><i></i><i></i><i></i></i>'));
const nav = [["brand", "Brand"], ["colour", "Colour"], ["type", "Type"], ["space", "Space"], ["icons", "Icons"], ["board", "Board"], ["components", "Components"], ["art", "3D art"], ["motion", "Motion"], ["sounds", "Sounds"], ["code", "Code"], ["rules", "Rules"]];

/* Light and dark blocks that hold whatever the theme of the page is: the custom properties of the emitted style sheet. */
const css = previewCss(t, fonts);
const block = (selector: string, from = css) => {
  const at = from.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`showcase: the emitted CSS has no ${selector}`);
  return from.slice(from.indexOf("{", at) + 1, from.indexOf("}", at));
};
const dark = block(':root[data-theme="dark"]');
const themed = new Set([...dark.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
const light = block(":root").split("\n").filter((l) => themed.has(/(--[\w-]+):/.exec(l)?.[1])).join("\n");
const darkLast = [...css.matchAll(/^:root\[data-theme="dark"\] (\[data-board-theme="\w+"\]) \{([^}]+)\}/gm)].map((m) => `.rc-dark ${m[1]}, .rc-dark${m[1]} {${m[2]}}`).join("\n");
const faces = Object.values(fonts.families).flatMap((f) => f.faces.map((x) => `@font-face { font-family: "${f.family}"; src: url("fonts/${x.file}") format("truetype"); font-weight: ${x.weight}; font-style: ${"italic" in x && x.italic ? "italic" : "normal"}; font-display: swap; }`));
writeFileSync(out("tokens.css"), [...faces, css, `.rc-light {${light}\n  color-scheme: light;\n}`, `.rc-dark {${dark}  color-scheme: dark;\n}`, darkLast, ":root {", ...t.avatar.gradients.map(([a, b], i) => `  --rc-avatar-${i}: linear-gradient(135deg, ${a}, ${b});`), ...(["light", "dark"] as const).map((k) => `  --rc-bevel-${k}: ${t.board.bevel[k].map((b) => `inset ${b.x}px ${b.y}px ${b.blur}px ${cssColor(parseToken(b.color))}`).join(", ")};`), `  --rc-check: radial-gradient(circle, ${t.board.checkGlow.stops.map((x) => `${cssColor(parseToken(x.color))} ${x.at * 100}%`).join(", ")});`, ...(["white", "black", "lifted"] as const).map((k) => { const p = t.board.pieceShadows[k]!; return `  --rc-piece-shadow-${k}: drop-shadow(0 ${p.y}px ${p.sigma}px ${cssColor(parseToken(p.color))});`; }), "}\n"].join("\n"));
copy(path.join(HERE, "page.css"), "page.css");
copy(path.join(HERE, "page.js"), "page.js");

/* The rules of chess for the board: chess.js (BSD-2-Clause) as a plain script. */
const chess = createRequire(path.join(REPO, "apps/web/package.json")).resolve("chess.js");
writeFileSync(out("chess.js"), `/* chess.js, https://github.com/jhlywa/chess.js, BSD-2-Clause. Copyright (c) Jeff Hlywa. */\n(() => {\nconst exports = {};\n${text(chess).replace(/^\/\/# sourceMappingURL.*$/m, "")}\nwindow.Chess = exports.Chess;\n})();\n`);

const data = {
  game: JSON.parse(text(path.join(HERE, "game.json"))) as unknown,
  grades: t.board.badges,
  geometry: Object.fromEntries(Object.entries(t.board.geometry).map(([n, v]) => [n, "value" in v ? v.value : v])),
  arrows: t.board.arrows,
  motion: t.motion.tokens,
  curves: Object.fromEntries(Object.entries(t.motion.curves).map(([n, c]) => [n, `cubic-bezier(${c.bezier.join(",")})`])),
  icons: Object.fromEntries(Object.entries(icons.icons).map(([n, i]) => [n, [path.basename(i.file, ".svg"), i.area, i.usage, i.weights]])),
  gain: soundList.opponentGain,
  sounds: Object.fromEntries(Object.entries(soundList.sounds).map(([n, s]) => [n, s.files])),
  calls,
};
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${TITLE}</title>
<meta name="claude:search" content="${ABOUT}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<link rel="stylesheet" href="tokens.css">
<link rel="stylesheet" href="page.css">
</head>
<body>
<a class="skip" href="#top">Skip to the page</a>
${symbol}
<header class="bar"><div class="wrap"><a class="home" href="#top">${mark(28)}<b class="rc-type-wordmark">ReplayChess</b></a><div class="c-seg theme" role="radiogroup" aria-label="Theme" id="theme"><button type="button" role="radio" aria-checked="false" data-v="light" class="rc-type-ui">Light</button><button type="button" role="radio" aria-checked="false" data-v="dark" class="rc-type-ui">Dark</button></div></div></header>
<nav class="scroll" id="nav" aria-label="Sections">${nav.map(([id, label]) => `<a href="#${id}">${label}</a>`).join("")}</nav>
<main>
${body}
</main>
<footer class="wrap foot"><p>Made from the token files on ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. Names of players and ratings in the components are samples; the game on the first screen, its marks and its evaluations are real.</p><p>Geist and Geist Mono, SIL Open Font Licence, Vercel. Instrument Serif, SIL Open Font Licence, Instrument. Icons by Lucide, ISC licence. chess.js, BSD licence, Jeff Hlywa.</p></footer>
<dialog id="viewer" aria-label="Picture"></dialog>
<div class="say rc-type-ui" id="say" role="status"></div>
<script type="application/json" id="data">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>
<script src="chess.js"></script>
<script src="page.js"></script>
</body>
</html>
`;
writeFileSync(out("index.html"), html);

/* What goes into the artifact. */
const files = readdirSync(SITE, { recursive: true }).map(String).filter((f) => statSync(path.join(SITE, f)).isFile() && !path.basename(f).startsWith(".")).sort();
const bytes = files.reduce((n, f) => n + statSync(path.join(SITE, f)).size, 0);
for (const f of files.filter((x) => /\.(html|css|js|svg)$/.test(x))) if (text(path.join(SITE, f)).includes(homedir())) throw new Error(`showcase: ${f} names a folder of this computer`);
if (files.length > 256 || bytes > 60e6) throw new Error(`showcase: ${files.length} files, ${bytes} bytes is over the limit of one publish call`);
writeFileSync(path.join(OUT, "publish.json"), `${JSON.stringify({ title: TITLE, icon: "palette", files: files.map((f) => ({ as: f, path: path.join(SITE, f) })) }, null, 2)}\n`);
const missing = art.filter((a) => !a.ready).map((a) => a.id);
console.log(`${files.length} files, ${(bytes / 1e6).toFixed(1)} MB: ${path.join(SITE, "index.html")}`);
console.log(`3D art: ${art.length - missing.length} of ${art.length}.${missing.length ? ` Not rendered: ${missing.join(", ")}` : ""}`);
