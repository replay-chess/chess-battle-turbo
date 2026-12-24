// Stand-ins for the raw shots, for work on the design before the apps are ready: captures of the web app at phone width
// and design boards, laid out in the size of each device with a drawn status bar. They are scaled up, so they are soft,
// and `build` and `check` refuse them unless --allow-standins is given.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { REF } from "./env";
import { finish, Renderer } from "./render";
import { DEVICES, shotsOf, STATUS_TIME, type Appearance, type Device, type PlatformId } from "./spec";
import { page } from "./template";

export const MARKER = "STANDINS.json";

interface Source {
  file: string;
  /** Size of the source in points and the height of the bar that stays at the bottom. */
  w: number;
  h: number;
  bar: number;
  /** The source has its own free strips for the status bar and the home indicator. */
  insets?: { top: number; bottom: number };
  dark: boolean;
  /** Patches in source points that hide names of test users and links of the website. */
  patches?: string;
}

const LIGHT = { bg: "#FAF9F6", ink: "#1A1A1A", soft: "#5F5F5D" };
const DARK = { bg: "#000000", ink: "#FFFFFF", soft: "#9E9E9E" };
const avatar = (c: typeof LIGHT, fill: string) => `<b style="position:absolute;left:345px;top:9px;width:26px;height:26px;border-radius:50%;background:${fill};color:${c.soft};font:500 11px/26px 'Geist Mono';text-align:center">KO</b>`;
const web = (theme: Appearance, name: string, bar: number, patches = ""): Source => ({
  file: `app-${theme}/${name}.png`, w: 390, h: 844, bar, dark: theme === "dark",
  patches: avatar(theme === "dark" ? DARK : LIGHT, theme === "dark" ? "#161616" : "#F5F3F0") + patches,
});
const cover = (x: number, y: number, w: number, h: number, bg: string, html = "") => `<i style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:${bg};font-style:normal;white-space:nowrap">${html}</i>`;

const PHONE: Record<number, Source> = {
  1: web("light", "in-review-summary", 52),
  2: web("light", "in-review-moment1", 52),
  3: web("dark", "in-coach-legend-game", 92),
  4: web("light", "in-bank", 116),
  5: web("light", "in-weakness-ready", 56),
  6: web("dark", "in-home", 56, cover(14, 48, 340, 36, "#000", `<span style="font:400 28px/36px 'Instrument Serif';color:#fff;letter-spacing:-.01em">Good evening, knightowl_88.</span>`)),
  7: { file: "boards/iphone/V3iPhoneGame__your_move.png", w: 393, h: 852, bar: 0, insets: { top: 54, bottom: 34 }, dark: false },
  8: web("dark", "in-opening-detail", 126, cover(60, 0, 330, 44, "#000", `<span style="position:absolute;right:16px;font:400 13px/44px Geist;color:#9E9E9E">Openings</span>`)),
};
const board = (file: string, wide: boolean, bar: number): Source => ({ file: `boards/ipad/${file}.png`, w: wide ? 1194 : 834, h: wide ? 834 : 1194, bar, insets: { top: 24, bottom: 20 }, dark: false });
const IPAD = (wide: boolean): Record<number, Source> => {
  const v = wide ? "L" : "P";
  return {
    1: board(`V3iPad${v}Review__summary`, wide, 90), 2: board(`V3iPad${v}Review__moment`, wide, 90), 3: board(`V3iPad${v}Coach__typing`, wide, 170),
    4: board(`V3iPad${v}MistakeBank__default`, wide, 140), 5: board(`V3iPad${v}WeaknessProfile__default`, wide, 80), 6: board(`V3iPad${v}TrainHub__default`, wide, 80), 7: board(`V3iPad${v}Game__your_move`, wide, 110),
  };
};

/** A plain drawing of a status bar: time, four bars, waves, full battery. */
function statusBar(d: Device, dark: boolean): string {
  const ink = dark ? "#fff" : "#000";
  const phone = d.frame === "phone";
  const [size, top, left, right, k] = phone ? [17, 22, d.points * 0.139, d.points * 0.088, 1.05] : d.frame === "tablet" ? [12, 6, 24, 24, 0.72] : [13, 5, 16, 24, 0.8];
  const bars = [0, 1, 2, 3].map((i) => `<rect x="${i * 5.4}" y="${8.5 - i * 2.4}" width="3.4" height="${4.5 + i * 2.4}" rx="1" fill="${ink}"/>`).join("");
  const waves = [8.6, 5.4].map((r) => `<path d="M${36 - r * 0.72} ${12 - r * 0.72}A${r} ${r} 0 0 1 ${36 + r * 0.72} ${12 - r * 0.72}" fill="none" stroke="${ink}" stroke-width="2.2"/>`).join("") + `<circle cx="36" cy="11.4" r="1.6" fill="${ink}"/>`;
  return `<b style="left:${left}px;top:${top}px;font:600 ${size}px/22px system-ui;color:${ink}">${STATUS_TIME}</b>
<svg style="right:${right}px;top:${top + 11 - 6.5 * k}px" width="${76 * k}" height="${13 * k}" viewBox="0 0 76 13">${bars}${waves}<rect x="50" y="0" width="23" height="13" rx="4" fill="${ink}"/><rect x="74" y="4.2" width="1.6" height="4.6" rx=".8" fill="${ink}"/></svg>`;
}

function compose(d: Device, s: Source): { html: string; scale: number } {
  const scale = d.width / d.points;
  const H = d.height / scale;
  const c = s.dark ? DARK : LIGHT;
  const safe = d.frame === "phone" ? { top: 62, bottom: 34 } : d.frame === "tablet" ? { top: 24, bottom: 20 } : { top: 24, bottom: 24 };
  const k = d.points / s.w;
  const own = s.insets ?? { top: 0, bottom: 0 };
  const bar = (s.bar + own.bottom) * k;
  const top = s.insets ? Math.max(0, safe.top - own.top * k) : safe.top;
  const barTop = H - (s.insets ? 0 : safe.bottom) - bar;
  const slice = (y: number, h: number, from: number) =>
    `<div style="left:0;top:${y}px;width:${d.points}px;height:${h}px;overflow:hidden"><div style="position:absolute;left:0;top:${-from * k}px;width:${s.w}px;height:${s.h}px;transform:scale(${k});transform-origin:0 0"><img src="/src.png" width="${s.w}" height="${s.h}" style="position:absolute">${s.patches ?? ""}</div></div>`;
  const room = Math.min(barTop - top, (s.h - s.bar - own.bottom) * k);
  const body = `${slice(top, room, 0)}${slice(barTop, bar, s.h - s.bar - own.bottom)}${statusBar(d, s.dark)}
<i style="left:${d.points / 2 - 67}px;top:${H - 13}px;width:134px;height:5px;border-radius:3px;background:${s.dark ? "#fff" : "#000"}"></i>`;
  return { html: page(d.width, d.height, c.bg, "", `<div style="left:0;top:0;width:${d.points}px;height:${H}px;zoom:${scale};background:${c.bg}"><style>div>*{position:absolute}</style>${body}</div>`), scale };
}

export async function makeStandins(platform: PlatformId, out: string, r: Renderer): Promise<number> {
  let n = 0;
  mkdirSync(out, { recursive: true });
  const list: Record<string, string> = {};
  for (const d of DEVICES[platform]) {
    const sources = d.id === "ipad-13" || d.id === "tablet-7" ? IPAD(false) : d.id === "tablet-10" ? IPAD(true) : PHONE;
    mkdirSync(path.join(out, d.id), { recursive: true });
    for (const s of shotsOf(d)) {
      const src = sources[s.n]!;
      const file = path.join(REF, src.file);
      if (!existsSync(file)) throw new Error(`no stand-in source ${file}`);
      const { html } = compose(d, src);
      const { png } = await r.shoot(html, d.width, d.height, { "src.png": readFileSync(file) });
      writeFileSync(path.join(out, d.id, `${s.n}-${s.id}-raw.png`), await finish(png, "#000"));
      list[`${d.id}/${s.n}-${s.id}`] = src.file;
      n++;
    }
  }
  writeFileSync(path.join(out, MARKER), JSON.stringify({ about: "These are stand-ins, not screenshots of the app. Never upload pictures made from them.", list }, null, 1));
  return n;
}

