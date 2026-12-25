/** The HTML of the page, section by section. */
import { contrast, parseToken } from "../src/color";
import { num } from "../src/emit/common";
import type { Fonts } from "../src/fonts";
import type { IconMap } from "../src/icons";
import type { Tokens, TypeStyle } from "../src/tokens";
import { colorText } from "./calls";
import type { Specimen } from "./components";
import { avatar } from "./components";
import { esc, inline, type IconFn } from "./html";

export type Wave = { id: string; files: string[]; usage: string; seconds: number; path: string };
export type ArtItem = { id: string; usage: string; size: number; ready: boolean };
export type Context = {
  t: Tokens;
  fonts: Fonts;
  icons: IconMap;
  icon: IconFn;
  mark: (size: number) => string;
  art: ArtItem[];
  waves: Wave[];
  specimens: (Specimen & { swift: string[]; kotlin: string[] })[];
  /** Views of the apps that have no specimen on the page. */
  alsoBuilt: { swift: string[]; kotlin: string[] };
  rules: { principles: string[]; forbidden: string[]; swift: string; kotlin: string };
  appIcons: { id: string; label: string; note: string }[];
};

const section = (id: string, title: string, intro: string, body: string) => `
<section id="${id}" aria-labelledby="${id}-h"><div class="wrap">
<header class="head"><h2 id="${id}-h">${title}</h2><p>${intro}</p></header>
${body}
</div></section>`;
const sub = (title: string, note = "") => `<div class="sub"><h3>${title}</h3>${note ? `<p>${note}</p>` : ""}</div>`;
const both = (html: (theme: "light" | "dark") => string, cls = "") => `<div class="pair ${cls}"><div class="rc-light">${html("light")}</div><div class="rc-dark">${html("dark")}</div></div>`;
const kebab = (n: string) => n.replace(/([A-Z])/g, "-$1").replace(/([a-z])(\d)/g, "$1-$2").toLowerCase();

export function hero(c: Context): string {
  const lead = c.rules.principles.filter((p) => p.startsWith("**")).slice(0, 4);
  return `
<section id="top" class="hero"><div class="wrap">
<div class="intro"><h1>ReplayChess design&nbsp;system</h1>
<p>One set of colours, type, icons, pieces, sounds and motion for the iPhone, iPad and Android apps. This page is drawn from the same files that write the Swift and Kotlin code.</p>
<ul class="lead">${lead.map((p) => `<li>${inline(p)}</li>`).join("")}</ul></div>
<div class="stage" id="stage" role="group" aria-label="The Opera Game, Paris 1858, move by move">
<div class="c-player" id="opp">${avatar("DB", 5)}<span><b class="rc-type-button">Duke of Brunswick</b><small class="rc-type-rating" id="opp-sub">with Count Isouard</small></span><span class="evalbox"><i class="evalbar"><i id="eval"></i></i><b class="rc-type-rating" id="score"></b></span></div>
<div class="board" id="game"></div>
<div class="c-player c-player-own" id="own">${avatar("PM", 4)}<span><b class="rc-type-button">Paul Morphy</b><small class="rc-type-rating" id="own-sub"></small></span><span id="grade" class="grade" aria-live="polite"></span></div>
<div class="strip" id="strip" tabindex="-1"></div>
<p class="note rc-type-body" id="note"></p>
<div class="reviewbar"><button type="button" class="c-icon c-icon-outline" id="g-back" aria-label="Previous move" title="Previous move">${c.icon("movePrevious", 18)}</button><button type="button" class="c-btn c-primary c-large rc-type-button" id="g-next">Next Move</button><button type="button" class="c-icon c-icon-outline" id="g-flip" aria-label="Flip the board" title="Flip the board">${c.icon("flipBoard", 18)}</button><button type="button" class="c-icon c-icon-outline" id="g-sound" aria-label="Sound" aria-pressed="true" title="Sound">${c.icon("soundOn", 18)}</button></div>
</div>
</div></section>`;
}

export function brand(c: Context): string {
  const real = [
    ["ios", 60, "Home Screen, 60"],
    ["ios", 40, "Spotlight, 40"],
    ["ios", 29, "Settings, 29"],
    ["android", 48, "Android, 48"],
  ] as const;
  const marks: [string, number[], string][] = [
    ["full", [120, 48], "The whole logo in its greys. From 48: launch screen, sign-in, about."],
    ["mono", [120, 48, 32], "The whole logo in one colour. From 32: share pictures."],
    ["small", [30, 28, 20, 14], "Bold knight, ring and two hilts. 14 to 31: top bars."],
    ["glyph", [30, 24, 16, 12], "Knight and ring. 12 to 31: beside a line of text."],
  ];
  const draw = (id: string, size: number, theme: string) => (id === "full" ? `<img src="brand/mark-full-${theme}.svg" width="${size}" height="${size}" alt="">` : `<svg width="${size}" height="${size}" aria-hidden="true"><use href="#m-${id}"/></svg>`);
  return section(
    "brand",
    "Brand and app icon",
    "The logo stays what it was: a knight in a ring with two crossed swords. The icon is a clean 3D remaster of it.",
    `<div class="icons4">${c.appIcons.map((a) => `<figure><img src="brand/icon-${a.id}-640.webp" width="320" height="320" alt="App icon, ${a.label.toLowerCase()}"><figcaption><b>${a.label}</b>${a.note}</figcaption></figure>`).join("")}</div>
${sub("At its real size", "As the phone shows it. The knight has to read at 29.")}
${both((theme) => `<div class="realrow">${real.map(([kind, size, label]) => `<figure><img src="brand/${kind === "android" ? "android" : `icon-${theme}`}-${size}@2x.webp" srcset="brand/${kind === "android" ? "android" : `icon-${theme}`}-${size}@2x.webp 2x, brand/${kind === "android" ? "android" : `icon-${theme}`}-${size}@3x.webp 3x" width="${size}" height="${size}" alt=""><figcaption>${label}</figcaption></figure>`).join("")}</div>`)}
${sub("The mark", "Four drawings of one logo. Each is made for its size, so small ones stay clear.")}
${both((theme) => `<div class="marklist">${marks.map(([id, sizes, note]) => `<div><div class="markrow">${sizes.map((s) => draw(id, s, theme)).join("")}</div><b>${id}</b><span>${note}</span></div>`).join("")}</div>`)}`,
  );
}

export function colour(c: Context): string {
  const titles: Record<string, [string, string]> = {
    surface: ["Surfaces", "Warm paper by day, true black by night."],
    text: ["Text", "textSoft is the default for anything secondary. Beside each name is its contrast on the page, light and then dark. 4.5 is the least for text, so the last three are never used for something a person must read."],
    line: ["Lines", "Borders do the work that shadows do elsewhere."],
    accent: ["Accent", "Dark brown in light, white in dark. It fills the one main action and what is on."],
    status: ["Status", "Always with a word or a symbol beside it."],
    overlay: ["Covers", "Over content, never as decoration."],
    meaning: ["Meaning", "Narration, links, the legend's moves and stars. Not for buttons."],
  };
  const bg = { light: parseToken(c.t.color.bg!.light), dark: parseToken(c.t.color.bg!.dark) };
  const cell = (n: string, group: string) => {
    const v = `var(--rc-${kebab(n)})`;
    if (group === "text") return `<b style="color:${v}">Aa</b>`;
    if (group === "line") return `<i class="linebox" style="border-color:${v}"></i>`;
    if (group === "overlay") return `<i class="under"></i><i class="over" style="background:${v}"></i>`;
    if (/^on[A-Z]/.test(n)) return `<i class="solid" style="background:var(--rc-${n === "onAccent" ? "accent" : n === "onDanger" ? "danger" : "warn"})"></i><b style="color:${v}">Aa</b>`;
    if (/Border$/.test(n)) return `<i class="linebox" style="border-color:${v}"></i>`;
    return `<i class="solid" style="background:${v}"></i>`;
  };
  const groups = [...new Set(Object.values(c.t.color).map((x) => x.group))];
  const strip = (theme: "light" | "dark") =>
    ["bg", "surface", "fill", "text", "accent", "good", "warn", "bad"].map((n) => `<div style="background:var(--rc-${kebab(n)})"><span style="color:${contrast(parseToken("#FFFFFF"), parseToken(c.t.color[n]![theme])) > 4.4 ? "#fff" : "#000"}"><b>${n}</b>${colorText(c.t.color[n]![theme])}</span></div>`).join("");
  return section(
    "colour",
    "Colour",
    "Every colour has a light and a dark value. In each tile the left half is light and the right half is dark, on their own grounds.",
    `<div class="palette"><div class="rc-light">${strip("light")}</div><div class="rc-dark">${strip("dark")}</div></div>
${groups
  .map((g) => {
    const list = Object.entries(c.t.color).filter(([, x]) => x.group === g);
    return `${sub(titles[g]?.[0] ?? g, titles[g]?.[1] ?? "")}<div class="tiles">${list
      .map(([n, x]) => {
        const ratio = g === "text" || ["accent", "good", "warn", "bad"].includes(n) ? `<i class="ratio">${contrast(parseToken(x.light), bg.light).toFixed(1)} · ${contrast(parseToken(x.dark), bg.dark).toFixed(1)}</i>` : "";
        return `<article class="tile"><div class="split"><div class="rc-light">${cell(n, g)}</div><div class="rc-dark">${cell(n, g)}</div></div><h4>${n}${ratio}</h4><p class="val">${colorText(x.light)}<br>${colorText(x.dark)}</p><p>${esc(x.usage)}</p></article>`;
      })
      .join("")}</div>`;
  })
  .join("")}
${sub("Avatars", "Six gradients behind white serif initials. The player's id picks one, so a player has the same colour on the web and in both apps.")}
<div class="avatars">${c.t.avatar.gradients.map(([a, b], i) => `<figure>${avatar(["KO", "TF", "MK", "RB", "PM", "DK"][i] ?? "RC", i, "xl")}<figcaption class="val">${a}<br>${b}</figcaption></figure>`).join("")}</div>`,
  );
}

const SAMPLES: Record<string, string> = {
  title: "Your Next Move",
  heading: "Resign this game?",
  onboardingTitle: "What do you want to work on?",
  emptyPage: "All Caught Up",
  result: "You won by checkmate",
  resultLarge: "Draw by repetition",
  resultCompact: "You lost on time",
  sectionSerif: "Moments to look at",
  cardSerif: "The Coach Needs a Game",
  paywallHead: "Keep your reviews coming",
  price: "$5",
  priceSummary: "$50",
  wordmark: "ReplayChess",
  statNumber: "84.6",
  bodyLarge: "You found the best move eleven times out of fourteen.",
  input: "knightowl_88",
  body: "The knight on f6 is pinned, so it cannot take back.",
  navTitle: "Mistake Bank",
  button: "Start Review",
  buttonSecondary: "Keep Playing",
  buttonAuth: "Continue With Email",
  ui: "10 positions are due today",
  uiStrong: "Weakness Profile",
  caption: "Other players see this name.",
  controlLabel: "Offer Draw",
  tabLabel: "Train",
  tabLabelCurrent: "Home",
  overline: "Moment 1 of 3",
  tag: "Rated",
  tagMedium: "Game starts here",
  clock: "4:21",
  clockCompact: "0:09.6",
  move: "Bxb5+  Nbd7  O-O-O",
  moveReview: "16. Qb8+  Nxb8",
  rating: "1184 → 1192 (+8)",
  axis: "10  20  30  40",
  codeInput: "4 1 7 9 0 2",
};

export function type(c: Context): string {
  const css = (s: TypeStyle) => `font:${s.weight} ${num(s.size)}px/${num(s.line)} var(--rc-font-${s.font})${s.tracking ? `;letter-spacing:${num(s.tracking)}em` : ""}${s.uppercase ? ";text-transform:uppercase" : ""}${s.tabular ? ";font-variant-numeric:tabular-nums" : ""}`;
  const about = { serif: "Titles, results and prices. One weight, never bold.", sans: "Everything a person reads or presses.", mono: "Clocks, moves, ratings and labels. Digits keep their width." };
  const row = ([n, s]: [string, TypeStyle]) => `<div class="face"><p style="${css(s)}">${esc(SAMPLES[n] ?? n)}</p><div><h4>${n}</h4><p class="val">${s.fluid ? `${s.fluid.min} to ${s.fluid.max}` : num(s.size)} / ${num(s.line)} · ${s.weight}${s.tracking ? ` · ${num(s.tracking)} em` : ""}</p><p>${esc(s.usage)}</p></div></div>`;
  return section(
    "type",
    "Type",
    "Three families, all free to ship. These are the font files of the apps, at their real size. Everything grows with the text size of the phone; bars, clocks and tags stop at 1.3 times.",
    (["serif", "sans", "mono"] as const)
      .map((f) => `<div class="family"><div class="famhead"><span style="font-family:var(--rc-font-${f})">${c.fonts.families[f].family}</span><p>${about[f]}</p></div><div class="faces faces-${f}">${Object.entries(c.t.typography.styles).filter(([, s]) => s.font === f).map(row).join("")}</div></div>`)
      .join(""),
  );
}

export function space(c: Context): string {
  const { t } = c;
  const list = (rows: [string, string, string][]) => `<div class="specs">${rows.map(([n, v, u]) => `<div><b>${n}</b><i class="val">${v}</i><span>${esc(u)}</span></div>`).join("")}</div>`;
  return section(
    "space",
    "Space, shape and depth",
    "Thirteen steps, square corners, hairlines. Sizes are points on iOS and dp on Android.",
    `<div class="steps">${t.spacing.steps.map((s) => `<figure><i style="width:${s}px;height:${s}px"></i><figcaption class="val">${s}</figcaption></figure>`).join("")}</div>
${list(Object.entries(t.spacing.named).map(([n, v]) => [n, num(v.value), v.usage]))}
${sub("Corners and lines", "Radius 0 is the rule. 4 is for move cells alone. Round is for round things.")}
<div class="shapes">${Object.entries(t.radius).map(([n, r]) => `<figure><i style="border-radius:${r.value}px"></i><figcaption><b>${n}</b> <span class="val">${n === "full" ? "full" : r.value}</span><br>${esc(r.usage)}</figcaption></figure>`).join("")}${Object.entries(t.stroke).map(([n, s]) => `<figure><u style="height:${s.value}px"></u><figcaption><b>${n}</b> <span class="val">${s.value}</span><br>${esc(s.usage)}</figcaption></figure>`).join("")}</div>
${sub("Shadows", "Only the board and what floats above the page. A card or a button never has one.")}
${both(() => `<div class="depth">${Object.entries(t.elevation).map(([n, e]) => `<figure><i style="--shadow:var(--rc-shadow-${n})"></i><figcaption><b>${n}</b><span class="val">y ${e.y}, blur ${e.blur}</span></figcaption></figure>`).join("")}</div>`)}
${sub("Sizes", "Where the platforms differ, iOS comes first.")}
${list(Object.entries(t.size).map(([n, v]) => [n, "value" in v ? num(v.value) : v.ios === v.android ? num(v.ios) : `${v.ios} / ${v.android}`, v.usage]))}`,
  );
}

export function icons(c: Context): string {
  const files = new Set(Object.values(c.icons.icons).map((i) => i.file)).size;
  return section(
    "icons",
    "Icons",
    `${Object.keys(c.icons.icons).length} meanings, ${files} drawings, one line style. Code asks for the meaning, such as offerDraw, so a picture can change in one place.`,
    `<div class="iconlab"><div><div class="tools"><label class="search">${c.icon("search", 16)}<span class="sr">Search the icons</span><input id="icon-q" type="search" placeholder="Search by meaning or picture" autocomplete="off"></label><p id="icon-count" class="val" role="status"></p></div><div class="icgrid" id="icon-grid">${Object.entries(c.icons.icons)
      .map(([n, i]) => `<button type="button" class="ic" data-n="${n}" data-s="${esc(`${n} ${i.file} ${i.area} ${i.usage}`.toLowerCase())}" aria-pressed="false" title="${esc(i.usage)}"><span>${c.icon(n, 16)}${c.icon(n, 20)}${c.icon(n, 24)}</span>${n}</button>`)
      .join("")}</div></div>
<aside class="zoom" id="icon-zoom" aria-live="polite"></aside></div>`,
  );
}

export function board(c: Context): string {
  const { t } = c;
  const pieces = ["wK", "wQ", "wR", "wB", "wN", "wP", "bK", "bQ", "bR", "bB", "bN", "bP"];
  const names: Record<string, string> = { K: "King", Q: "Queen", R: "Rook", B: "Bishop", N: "Knight", P: "Pawn" };
  const opt = (key: string, label: string, items: [string, string][], on: number) => `<div class="opt"><span id="l-${key}">${label}</span><div class="c-seg" role="radiogroup" aria-labelledby="l-${key}" data-opt="${key}">${items.map(([v, l], i) => `<button type="button" role="radio" aria-checked="${i === on}" data-v="${v}" class="rc-type-ui">${l}</button>`).join("")}</div></div>`;
  const scenes = [["moves", "Legal moves"], ["premove", "Premove"], ["check", "Check"], ["explain", "Explanation"], ["lines", "Engine lines"], ["promote", "Promotion"], ["over", "Game over"]];
  const grade = (id: string, b: { label: string; file?: string; glyph?: string; color?: string }) => (b.file ? `<img src="badges/${b.file}.svg" alt="">` : `<span class="glyphdisc" style="background:var(--rc-grade-${id})"><span>${b.glyph}</span></span>`);
  const ends = Object.values(t.board.endBadges).flatMap((b) => (b.byKing ? [["White", `${b.file}_white`, b.label], ["Black", `${b.file}_black`, b.label]] : [["", b.file, b.label]])) as string[][];
  return section(
    "board",
    "Board, pieces and badges",
    "The board is the one loud thing in the app. Squares are bevelled gradients that end on whole pixels; each piece is scaled once from its master to the exact size of the square.",
    `<div class="lab"><div class="board" id="lab"></div><div class="labside">
<div class="opt"><span id="l-scene">What the board says</span><div class="c-flow" role="radiogroup" aria-labelledby="l-scene" id="scenes">${scenes.map(([v, l], i) => `<button type="button" role="radio" aria-checked="${i === 0}" data-v="${v}" class="c-chip rc-type-button-secondary">${l}</button>`).join("")}</div><p id="scene-note"></p></div>
<div class="opt"><span id="l-theme">Theme</span><div class="themes" role="radiogroup" aria-labelledby="l-theme" id="themes">${Object.entries(t.board.themes).map(([n, b]) => `<button type="button" role="radio" aria-checked="${n === t.board.defaultTheme}" data-v="${n}" data-board-theme="${n}"><i><i></i><i></i><i></i><i></i></i>${b.label}</button>`).join("")}</div></div>
<div class="opts">${opt("size", "Pieces", [["std", "Standard"], ["large", "Large"]], 0)}${opt("shadow", "Shadow", [["classic", "Classic"], ["flat", "Flat"]], 0)}${opt("coords", "Coordinates", [["inside", "Inside"], ["off", "Off"]], 0)}${opt("dim", "Dim in dark", [["on", "On"], ["off", "Off"]], 0)}</div>
</div></div>
${sub("Pieces", "ReplayChess's own set, unchanged, from masters of 512 pixels.")}
<div class="pieces" data-board-theme="graphite">${pieces.map((p, i) => `<figure><div class="cell" data-piece="${p}"${(i + (i > 5 ? 1 : 0)) % 2 ? "" : " data-dark"}></div><figcaption>${p[0] === "w" ? "White" : "Black"} ${names[p[1]!]!.toLowerCase()}</figcaption></figure>`).join("")}</div>
${sub("Move badges", "ReplayChess's own drawings, as vectors. One on the board at a time, never during a live game. White on these discs is weak, so the name is always beside the badge or in its label.")}
<div class="badges">${Object.entries(t.board.badges).map(([n, b]) => `<figure>${grade(n, b)}<figcaption>${b.label}</figcaption></figure>`).join("")}</div>
<div class="badges badges-end">${ends.map(([side, file, label]) => `<figure><img src="badges/${file}.svg" alt=""><figcaption>${label}${side ? `<small>on the ${side.toLowerCase()} king</small>` : ""}</figcaption></figure>`).join("")}</div>
<div class="onboard"><div class="closeups" data-board-theme="graphite"><div class="cell" data-dark data-piece="wQ" data-badge="brilliant"></div><div class="cell" data-piece="bQ" data-badge="blunder"></div><div class="cell" data-dark data-piece="wN" data-badge="great_find"></div></div>
<div class="sizes"><p>On a square the badge is ${num((t.board.geometry.badge as { value: number }).value * 100)} % of the side and hangs ${num((t.board.geometry.badgeOffset as { value: number }).value * 100)} % over the corner. In text it has three sizes.</p>${([["badgeStrip", "Move strip"], ["badgeList", "Move list"], ["badgeTable", "Count table"]] as const).map(([k, l]) => { const s = (t.board.geometry[k] as { value: number }).value; return `<div class="sizerow">${["brilliant", "best", "book", "inaccuracy", "mistake", "blunder"].map((n) => `<img src="badges/${t.board.badges[n]!.file}.svg" width="${s}" height="${s}" alt="">`).join("")}<span>${l}, ${s}</span></div>`; }).join("")}</div></div>
${sub("Small boards", "In lists the board is flat and warm: no bevel, no coordinates, no piece shadow. 56 is the usual size.")}
${both(() => `<div class="minis">${[44, 56, 88, 120].map((s) => `<figure><div class="mini" data-fen="r1b1r1k1/ppq2pp1/2pb1n1p/8/3N4/2N1B2P/PPP2PP1/R2QR1K1" data-size="${s}" data-last="f3d4" style="width:${s}px;height:${s}px"></div><figcaption class="val">${s}</figcaption></figure>`).join("")}</div>`)}`,
  );
}

export function components(c: Context): string {
  const state = (label: string, names: string[]) => `<li data-built="${names.length > 0}"><b>${label}</b>${names.length ? names.map((n) => `<code>${n}</code>`).join(" ") : "not built yet"}</li>`;
  return section(
    "components",
    "Components",
    'At their phone size, drawn only from the tokens. <span class="wide">Light is on the left, dark on the right.</span><span class="narrow">The switch at the top shows them in the other theme.</span> They answer to a press.',
    c.specimens.map((s) => `<div class="spec" id="c-${s.id}"><div class="spechead"><h3>${s.title}</h3><p>${s.rule}</p><ul class="built">${state("SwiftUI", s.swift)}${state("Compose", s.kotlin)}</ul></div>${both((theme) => `<div class="phone">${s.html(theme)}</div>`)}</div>`).join("") +
      `<div class="also">${sub("Also in the apps", "Built from the same tokens, but not drawn on this page.")}<ul class="built">${state("SwiftUI", c.alsoBuilt.swift)}${state("Compose", c.alsoBuilt.kotlin)}</ul></div>`,
  );
}

export function art(c: Context): string {
  const ready = c.art.filter((a) => a.ready);
  const missing = c.art.filter((a) => !a.ready);
  return section(
    "art",
    "3D art",
    "Carved chess objects in near-black, ivory and brass. The materials swap between the themes, so a picture never melts into the page. One to a screen, 48 or larger, never in a button and never during a game.",
    `<div class="gallery" data-many="${ready.length > 12}">${ready.map((a) => `<figure><div class="pairart"><div class="rc-light"><img loading="lazy" src="art/${a.id}-light.webp" width="640" height="640" alt="${esc(a.usage)}, light"></div><div class="rc-dark"><img loading="lazy" src="art/${a.id}-dark.webp" width="640" height="640" alt="${esc(a.usage)}, dark"></div></div><figcaption><b>${a.id}</b>${esc(a.usage)}<span class="atsize"><span class="rc-light"><img loading="lazy" src="art/${a.id}-light.webp" width="${Math.min(a.size, 56)}" height="${Math.min(a.size, 56)}" alt=""></span><span class="rc-dark"><img loading="lazy" src="art/${a.id}-dark.webp" width="${Math.min(a.size, 56)}" height="${Math.min(a.size, 56)}" alt=""></span></span></figcaption></figure>`).join("")}</div>
${missing.length ? `${sub(`${missing.length} ${missing.length === 1 ? "picture" : "pictures"} to come`, `${ready.length} of ${c.art.length} are rendered. Until a picture exists, the apps show the screen without it.`)}<div class="specs">${missing.map((a) => `<div><b>${a.id}</b><i class="val">${a.size}</i><span>${esc(a.usage)}</span></div>`).join("")}</div>` : ""}`,
  );
}

export function motion(c: Context): string {
  const { t, icon } = c;
  const sq = (n: number, inner = "") => `<div class="lane" data-board-theme="graphite">${Array.from({ length: n }, (_, i) => `<i class="cell"${i % 2 ? " data-dark" : ""}></i>`).join("")}${inner}</div>`;
  const pic = (p: string) => `<div class="actor cellpiece" data-piece="${p}"></div>`;
  const box = '<div class="actor movebox rc-type-ui">Your review is ready</div>';
  const demo: Record<string, string> = {
    press: '<span class="actor c-btn c-primary rc-type-button">Start Review</span>',
    sheet: '<div class="miniphone"><div class="actor minisheet"><i class="c-grabber"></i></div></div>',
    spin: '<i class="actor c-spinner big"></i>',
    shimmer: '<div class="actor c-skel"><i></i><span><i></i><i></i></span></div>',
    pulse: '<i class="actor c-dot"></i>',
    glow: `<span class="actor ringed">${avatar("KO", 0, "l")}</span>`,
    routeProgress: '<div class="route"><i class="actor"></i></div>',
    progress: '<div class="c-progress wide"><i class="actor" style="width:28%"></i></div>',
    switchThumb: '<span class="actor c-switch solo" data-on="false"></span>',
    disclosure: `<span class="actor chev">${icon("disclosure", 24)}</span>`,
    countdownBeat: '<b class="actor beat rc-type-clock">0:05</b>',
    countdownRing: '<svg class="ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="15"/><circle class="actor" cx="18" cy="18" r="15" pathLength="100"/></svg>',
    clockColor: '<span class="actor c-clock rc-type-clock" data-state="running">1:00</span>',
    evalBar: '<span class="evalbar big"><i class="actor" style="width:38%"></i></span>',
    star: `<span class="actor c-stars">${icon("star", 28)}${icon("star", 28)}${icon("star", 28)}</span>`,
    toastTimer: '<div class="c-toast small"><span class="rc-type-ui">Link copied.</span><i class="actor"></i></div>',
    pieceSlide: sq(4, pic("wR")),
    pieceSlideFast: sq(4, pic("wR")),
    pieceSlideReview: sq(4, pic("wR")),
    captureFade: sq(1, pic("bN")),
    checkGlow: sq(1, `<div class="actor glowmark"></div>${pic("bK").replace("actor ", "")}`),
    promotionPicker: `<div class="lane minipromo actor" data-board-theme="graphite">${["wQ", "wR", "wB"].map((p) => `<div class="cellpiece" data-piece="${p}"></div>`).join("")}</div>`,
    illegalShake: sq(1, pic("wB")),
    dragLift: sq(1, pic("wN")),
  };
  return section(
    "motion",
    "Motion and touch",
    "Short and still. One curve for what enters, nothing bounces. Press a tile to play it.",
    `<div class="tools motiontools"><button type="button" class="c-btn c-primary rc-type-button" id="m-all">Play All</button><div class="c-seg" role="radiogroup" aria-label="Speed" id="m-speed"><button type="button" role="radio" aria-checked="true" data-v="1" class="rc-type-ui">Real speed</button><button type="button" role="radio" aria-checked="false" data-v="0.2" class="rc-type-ui">5 times slower</button></div><button type="button" role="switch" aria-checked="false" class="c-switchrow" id="m-reduce"><span><b class="rc-type-button">Reduce motion</b></span><i class="c-switch"></i></button></div>
<div class="moves" id="moves">${Object.entries(t.motion.tokens).map(([n, m]) => `<button type="button" class="mo" data-m="${n}"><span class="mostage">${(demo[n] ?? box).replaceAll("<div", "<span").replaceAll("</div>", "</span>")}</span><b>${n}</b><i class="val">${m.ms} ms${m.repeat ? ` × ${m.repeat}` : ""} · ${m.curve}</i><span>${esc(m.usage.split(/\s*Reduced: /)[0]!)}</span><small>Reduced: ${esc(m.usage.split(/\s*Reduced: /)[1]?.replace(/\.$/, "") ?? { instant: "at once", fade: "a 150 ms fade", still: "stands still", hidden: "not shown" }[m.reduced])}</small></button>`).join("")}</div>
${sub("Curves")}
<div class="curves">${Object.entries(t.motion.curves).map(([n, k]) => { const [a, b, x, y] = k.bezier; return `<figure><svg viewBox="-4 -14 108 128" aria-hidden="true"><path class="axis" d="M0 100H100M0 0H100"/><path class="handle" d="M0 100L${num(a * 100)} ${num(100 - b * 100)}M100 0L${num(x * 100)} ${num(100 - y * 100)}"/><path class="curve" d="M0 100C${num(a * 100)} ${num(100 - b * 100)} ${num(x * 100)} ${num(100 - y * 100)} 100 0"/></svg><figcaption><b>${n}</b><span class="val">${k.bezier.join(", ")}</span>${esc(k.usage)}</figcaption></figure>`; }).join("")}</div>
${sub("Haptics", "They follow the phone's own setting and one switch in the app. Never for the opponent's move, never every second, never in a game you only watch.")}
<table class="stack haptics"><thead><tr><th>Moment</th><th>iOS</th><th>Android</th><th>Name</th></tr></thead><tbody>${Object.entries(t.haptics).map(([n, h]) => `<tr><td>${esc(h.usage)}</td><td><code>${h.ios}</code></td><td><code>${h.android}</code>${h.androidRepeat ? ` × ${h.androidRepeat}` : ""}${h.androidFallback ? `<small>before Android ${{ 30: 11, 34: 14 }[h.androidMinApi!] ?? `API ${h.androidMinApi}`}: <code>${h.androidFallback}</code></small>` : ""}</td><td>${n}</td></tr>`).join("")}</tbody></table>`,
  );
}

export function sounds(c: Context, gain: number): string {
  return section(
    "sounds",
    "Sounds",
    "Eleven cues of felt and wood, made for ReplayChess. One cue per move; check comes before promotion, castling, capture and a plain move. Moves and captures have three takes that play in turn.",
    `<div class="tools"><button type="button" role="switch" aria-checked="false" class="c-switchrow" id="s-gain"><span><b class="rc-type-button">As the opponent's move</b><small class="rc-type-ui">Their moves play at ${num(gain * 100)} % of your volume</small></span><i class="c-switch"></i></button></div>
<div class="sounds">${c.waves.map((w) => `<button type="button" class="snd" data-files="${w.files.join(" ")}"><span class="playdisc">${c.icon("playMoves", 18)}</span><span><b>${w.id}</b><small>${esc(w.usage)}</small></span><svg viewBox="0 0 288 40" preserveAspectRatio="none" aria-hidden="true"><path d="${w.path}"/></svg><i class="val">${w.seconds.toFixed(2)} s${w.files.length > 1 ? ` · ${w.files.length} takes` : ""}</i></button>`).join("")}</div>`,
  );
}

export function code(c: Context, groups: string[]): string {
  const block = (title: string, text: string) => `<figure class="code"><figcaption><b>${title}</b><button type="button" class="c-btn c-text rc-type-ui" data-copy-block>Copy</button></figcaption><pre><code>${esc(text)}</code></pre></figure>`;
  return section(
    "code",
    "In Swift and Kotlin",
    "The two apps call the same names. This list is checked against the generated code each time the page is built. Press a call to copy it.",
    `<div class="codes">${block("Swift", c.rules.swift)}${block("Kotlin", c.rules.kotlin)}</div>
<div class="tools"><label class="search">${c.icon("search", 16)}<span class="sr">Search the tokens</span><input id="call-q" type="search" placeholder="Search a token or its use" autocomplete="off"></label><p id="call-count" class="val" role="status"></p></div>
<div class="c-flow callgroups" role="radiogroup" aria-label="Kind of token" id="call-groups">${groups.map((g, i) => `<button type="button" role="radio" aria-checked="${i === 0}" class="c-chip rc-type-button-secondary" data-v="${g}">${g}</button>`).join("")}</div>
<div class="calls" id="calls"></div>`,
  );
}

export function rules(c: Context): string {
  return section(
    "rules",
    "Rules",
    "What holds the two apps together when a screen is not on this page.",
    `<div class="rules"><div><h3>Always</h3><ol>${c.rules.principles.map((p) => `<li>${inline(p)}</li>`).join("")}</ol></div><div><h3>Never</h3><ul>${c.rules.forbidden.map((p) => `<li>${inline(p)}</li>`).join("")}</ul></div></div>`,
  );
}
