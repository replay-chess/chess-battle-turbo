// The design of one picture. Everything is a share of the picture's width, so the sizes of one family look the same.
import { frameGeometry, slab, type FrameGeometry } from "./frame";
import { FEATURE, GROUND, type Device, type Shot } from "./spec";

export interface Box { x: number; y: number; w: number; h: number }
/** The visible part of an art file, in shares of the file. */
export interface ArtBox { x: number; y: number; w: number; h: number; px: number }

export interface Plan {
  frame: FrameGeometry;
  /** Where the whole art file goes (whole pixels) and where its visible part is. */
  art: Box;
  artVisible: Box;
  type: { size: number; line: number; left: number; top: number; note: number; noteTop: number };
  lines: string[];
}

const px = Math.round;

export function plan(d: Device, s: Shot, art: ArtBox): Plan {
  const W = d.width;
  const wide = d.frame === "tablet";
  const flat = d.frame === "none";
  const lines = wide ? s.wide : s.tall;
  const m = wide
    ? { size: 0.104, line: 0.93, left: 0.082, top: 0.05, note: 0.0165, noteGap: 0.012, gap: 0.034, share: 0.84 }
    : flat
      ? { size: 0.132, line: 0.88, left: 0.08, top: 0.052, note: 0.027, noteGap: 0.016, gap: 0.04, share: 0.84 }
      : { size: 0.15, line: 0.89, left: 0.08, top: 0.082, note: 0.027, noteGap: 0.02, gap: 0.046, share: 0.84 };
  const size = px(W * m.size);
  const line = px(size * m.line);
  const top = px(W * m.top);
  const rows = wide ? 2 : 3;
  const note = px(W * m.note);
  const noteTop = top + rows * line + px(W * m.noteGap);
  const deviceTop = noteTop + px(note * 1.35) + px(W * m.gap);
  const frame = frameGeometry({ kind: d.frame, canvasW: W, top: deviceTop, share: m.share, rawW: d.width, rawH: d.height, points: d.points, corner: d.corner });

  const visibleW = W * (wide ? s.art.wideSize : s.art.size) * (flat ? 0.92 : 1);
  const file = px(visibleW / art.w);
  // The device's corner falls away over 0.6 of its radius: the foot stops before that, the rest may reach the margin.
  const straight = frame.x + frame.width - 0.62 * (frame.screenR + frame.metal + frame.border);
  const right = Math.min(frame.x + frame.width, straight + (1 - (s.art.stands ?? 1)) * visibleW);
  const foot = art.y + art.h * (s.art.foot ?? 1);
  // it stands on the top edge of the device: its foot is round, so the front of it comes a little lower than the edge
  const sink = W * (wide ? 0.009 : 0.013);
  const box = { x: px(right - (art.x + art.w) * file), y: px(deviceTop + sink - foot * file), w: file, h: file };
  return {
    frame, art: box, lines,
    artVisible: { x: box.x + art.x * file, y: box.y + art.y * file, w: art.w * file, h: art.h * file },
    type: { size, line, left: px(W * m.left), top, note, noteTop },
  };
}

/** How much of the raw shot is in the picture, counted from its top: the lower edge of the picture cuts the device. */
export function visibleShare(d: Device, s: Shot): number {
  if (d.layout === "raw") return 1;
  const { frame: f } = plan(d, s, { x: 0, y: 0, w: 1, h: 1, px: 1 }); // the object does not move the device
  return Math.min(1, (d.height - f.screenY) / f.screenH);
}

const FACES = `
@font-face{font-family:"Instrument Serif";src:url(/fonts/InstrumentSerif-Regular.ttf)}
@font-face{font-family:Geist;font-weight:400;src:url(/fonts/Geist-Regular.ttf)}
@font-face{font-family:Geist;font-weight:500;src:url(/fonts/Geist-Medium.ttf)}
@font-face{font-family:Geist;font-weight:600;src:url(/fonts/Geist-SemiBold.ttf)}
@font-face{font-family:"Geist Mono";font-weight:500;src:url(/fonts/GeistMono-Medium.ttf)}
*{margin:0;padding:0;box-sizing:border-box}html,body{overflow:hidden}
body{position:relative;font-kerning:normal;text-rendering:geometricPrecision;-webkit-font-smoothing:antialiased}
body>*{position:absolute}img{display:block}`;

export const page = (w: number, h: number, bg: string, css: string, body: string): string =>
  `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><style>${FACES}html,body{width:${w}px;height:${h}px;background:${bg}}${css}</style></head><body>${body}</body></html>`;

/** The device with the raw shot in it, cut by the lower edge of the picture. */
function device(d: Device, s: Shot, p: Plan): string {
  const { frame: f } = p;
  const H = d.height;
  const dark = s.ground === "dark";
  const inset = f.metal + f.border;
  const h = f.screenH + 2 * inset;
  const shadow = dark ? "" : `<div style="left:${f.x}px;top:${f.y}px;width:${f.width}px;height:${h}px;border-radius:${f.screenR + inset}px;box-shadow:0 ${px(d.width * 0.016)}px ${px(d.width * 0.07)}px rgba(58,42,24,.26)"></div>`;
  const image = `<img src="/raw.png" width="${f.screenW}" height="${f.screenH}" style="left:${f.screenX}px;top:${f.screenY}px;clip-path:path('${slab(0, 0, f.screenW, f.screenH, f.screenR)}')">`;
  if (d.frame === "none") {
    // Google: no device imagery. The app's screen is a card with a hairline.
    const line = dark ? "rgba(244,236,221,.30)" : "rgba(42,33,26,.34)";
    return `${shadow}${image}<svg width="${d.width}" height="${H}" style="left:0;top:0"><path d="${slab(f.screenX - 1, f.screenY - 1, f.screenW + 2, f.screenH + 2, f.screenR + 1)}" fill="none" stroke="${line}" stroke-width="2"/></svg>`;
  }
  const r = f.screenR + inset;
  const metal = dark ? { side: "#4B463F", light: "#8F877A", key: "#3E3A34" } : { side: "#3A3631", light: "#7C746A", key: "#2C2925" };
  const keyW = Math.max(3, px(f.width * 0.0055));
  const key = (side: "l" | "r", y: number, len: number) =>
    `<rect x="${side === "l" ? f.x - keyW : f.x + f.width - keyW}" y="${px(f.y + h * y)}" width="${2 * keyW}" height="${px(h * len)}" rx="${keyW * 0.8}" fill="${metal.key}"/>`;
  const keys = d.frame === "phone" ? key("l", 0.183, 0.032) + key("l", 0.246, 0.062) + key("l", 0.323, 0.062) + key("r", 0.268, 0.1) : "";
  const hair = Math.max(1.5, f.width * 0.0014);
  return `${shadow}<svg width="${d.width}" height="${H}" style="left:0;top:0">${keys}
<path d="${slab(f.x, f.y, f.width, h, r)}" fill="${metal.side}"/>
<path d="${slab(f.x + hair / 2, f.y + hair / 2, f.width - hair, h - hair, r - hair / 2)}" fill="none" stroke="${metal.light}" stroke-width="${hair}"/>
<path d="${slab(f.x + f.metal, f.y + f.metal, f.width - 2 * f.metal, h - 2 * f.metal, r - f.metal)}" fill="#050505"/></svg>${image}`;
}

export function storePicture(d: Device, s: Shot, p: Plan): string {
  const g = GROUND[s.ground];
  const { type: t, artVisible: v, frame: f } = p;
  const W = d.width;
  const css = `
h1{left:${t.left}px;top:${t.top}px;font:400 ${t.size}px/${t.line}px "Instrument Serif";letter-spacing:-.018em;color:${g.text};white-space:nowrap}
h1 span{display:block;width:max-content}
.note{left:${t.left + px(t.size * 0.02)}px;top:${t.noteTop}px;font:500 ${t.note}px/1.35 Geist;color:${g.soft};white-space:nowrap}
.contact{left:${px(v.x + v.w * 0.05)}px;top:${px(f.y - W * 0.004)}px;width:${px(v.w * (s.art.stands ?? 1) - v.w * 0.1)}px;height:${px(W * 0.016)}px;border-radius:50%;background:rgba(10,7,4,.55);filter:blur(${px(W * 0.005)}px)}`;
  const body = `<h1>${p.lines.map((l) => `<span>${l}</span>`).join("")}</h1>${s.note ? `<p class="note">${s.note}</p>` : ""}
${device(d, s, p)}<div class="contact"></div><img src="/art.png" width="${p.art.w}" height="${p.art.h}" style="left:${p.art.x}px;top:${p.art.y}px">`;
  return page(d.width, d.height, g.bg, css, body);
}

export function featureGraphic(): string {
  const g = GROUND.brass;
  const css = `h1{left:0;width:100%;top:40px;text-align:center;font:400 112px/1 "Instrument Serif";letter-spacing:-.02em;color:${g.text}}
h1 span{display:inline-block}`;
  return page(FEATURE.width, FEATURE.height, g.bg, css, `<img src="/scene.png" width="1024" height="500" style="left:0;top:0"><h1><span>${FEATURE.name}</span></h1>`);
}
