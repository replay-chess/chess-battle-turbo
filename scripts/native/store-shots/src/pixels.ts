// Measurements on raw pixels: how sharp a picture is, and what its status bar shows. No artwork to compare with is kept.
import { sharp } from "./env";

export interface Grey { data: Uint8Array; w: number; h: number }
export interface Rgb { data: Uint8Array; w: number; h: number }

export async function grey(input: string | Buffer, area?: { left: number; top: number; width: number; height: number }): Promise<Grey> {
  let s = sharp(input).flatten({ background: "#000" });
  if (area) s = s.extract(area);
  const { data, info } = await s.greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

export async function rgb(input: string | Buffer, area?: { left: number; top: number; width: number; height: number }): Promise<Rgb> {
  let s = sharp(input).flatten({ background: "#000" });
  if (area) s = s.extract(area);
  const { data, info } = await s.toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

/** How much of a strong edge happens in its steepest single pixel: about .8 to 1 for a picture in its own pixels, clearly less
 *  after enlarging. Median over all strong edges along the rows. Returns null when there is too little to measure. */
export function crispness(g: Grey): number | null {
  const R = 4;
  const seen: number[] = [];
  for (let y = 1; y < g.h; y += 2) {
    const row = y * g.w;
    for (let x = R; x < g.w - R; x++) {
      const total = Math.abs(g.data[row + x + R]! - g.data[row + x - R]!);
      if (total < 110) continue;
      let top = 0;
      let at = 0;
      for (let k = -R; k < R; k++) {
        const step = Math.abs(g.data[row + x + k + 1]! - g.data[row + x + k]!);
        if (step > top) { top = step; at = k; }
      }
      if (at !== 0) continue; // count every edge once, where it is steepest
      seen.push(Math.min(1, top / total));
    }
  }
  if (seen.length < 400) return null;
  seen.sort((a, b) => a - b);
  return seen[seen.length >> 1]!;
}

export interface StatusBar {
  bg: [number, number, number];
  problems: string[];
}

interface Run { x0: number; x1: number; y0: number; y1: number; peak: number; colour: number; fill: number }

/** Reads the right side of a status bar: four full signal bars, full waves, a full battery without colour, nothing that a
 *  notification would leave in the middle. `strip` is the status bar alone; `timeRight` is where the clock ends. */
export function statusBar(strip: Rgb, timeRight: number, middleMayHaveText: boolean): StatusBar {
  const { data, w, h } = strip;
  const at = (x: number, y: number, c: number) => data[(y * w + x) * 3 + c]!;
  const mid = (c: number) => { const v: number[] = []; for (let x = 0; x < w; x += 7) v.push(at(x, 1, c)); v.sort((a, b) => a - b); return v[v.length >> 1]!; };
  const bg: [number, number, number] = [mid(0), mid(1), mid(2)];
  const far = (x: number, y: number) => Math.max(Math.abs(at(x, y, 0) - bg[0]), Math.abs(at(x, y, 1) - bg[1]), Math.abs(at(x, y, 2) - bg[2]));
  const sat = (x: number, y: number) => Math.max(at(x, y, 0), at(x, y, 1), at(x, y, 2)) - Math.min(at(x, y, 0), at(x, y, 1), at(x, y, 2));
  const problems: string[] = [];

  const runs: Run[] = [];
  let run: Run | undefined;
  for (let x = Math.min(w - 1, Math.ceil(timeRight)); x < w; x++) {
    let y0 = -1; let y1 = -1; let peak = 0;
    for (let y = 0; y < h; y++) { const f = far(x, y); if (f > 34) { if (y0 < 0) y0 = y; y1 = y; } peak = Math.max(peak, f); }
    if (y0 < 0) { if (run) { runs.push(run); run = undefined; } continue; }
    run = run ? { ...run, x1: x, y0: Math.min(run.y0, y0), y1: Math.max(run.y1, y1), peak: Math.max(run.peak, peak) } : { x0: x, x1: x, y0, y1, peak, colour: 0, fill: 0 };
  }
  if (run) runs.push(run);
  const ink = runs.filter((r) => r.x1 - r.x0 >= 1);
  const full = Math.max(1, ...ink.map((r) => r.peak));
  const right = ink.filter((r) => r.x0 > w * 0.6);
  if (!middleMayHaveText && ink.some((r) => r.x0 < w * 0.6)) problems.push("something stands beside the clock (a notification?)");

  // the battery is the widest thing on the right
  const wide = (r: Run) => r.x1 - r.x0 + 1;
  const battery = right.reduce<Run | null>((a, r) => (!a || wide(r) > wide(a) ? r : a), null);
  const before = battery ? right.filter((r) => r.x1 < battery.x0) : [];
  if (!battery || before.length < 2) { problems.push("no signal, Wi-Fi and battery found on the right"); return { bg, problems }; }
  const bars = before.slice(0, 4);
  const tall = (r: Run) => r.y1 - r.y0 + 1;
  const rising = bars.length === 4 && bars.every((r, i) => i === 0 || (tall(r) > tall(bars[i - 1]!) && Math.abs(wide(r) - wide(bars[0]!)) <= 3));
  if (!rising) problems.push("no four signal bars found");
  else {
    const faint = bars.findIndex((r) => r.peak < full * 0.8);
    if (faint >= 0) problems.push(`signal is not full (bar ${faint + 1} of 4 is faint)`);
  }
  const wifi = before[4];
  if (rising && !wifi) problems.push("no Wi-Fi sign found");
  if (rising && wifi) {
    let top = 0;
    for (let y = wifi.y0; y <= wifi.y0 + tall(wifi) * 0.3; y++) for (let x = wifi.x0; x <= wifi.x1; x++) top = Math.max(top, far(x, y));
    if (top < full * 0.8) problems.push("Wi-Fi is not full");
  }
  let coloured = 0; let filled = 0; let n = 0;
  const cy = Math.round((battery.y0 + battery.y1) / 2);
  for (let y = cy - 2; y <= cy + 2; y++)
    for (let x = battery.x0; x <= battery.x1; x++) { n++; if (sat(x, y) > 60) coloured++; if (far(x, y) > full * 0.6) filled++; }
  if (coloured / n > 0.2) problems.push("the battery has a colour (charging or low)");
  else if (filled / n < 0.75) problems.push("the battery is not full");
  return { bg, problems };
}
