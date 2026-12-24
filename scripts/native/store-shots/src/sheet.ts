// One picture with every finished picture on it: first as the store shows them (small, three side by side, on white and on
// black), then each set in a row.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sharp } from "./env";
import type { Renderer } from "./render";
import { DEVICES, FEATURE, outName, shotsOf, type PlatformId } from "./spec";
import { isStandinBuild } from "./build";
import { page } from "./template";

export async function sheet(folders: Partial<Record<PlatformId, string>>, file: string, r: Renderer): Promise<void> {
  const W = 2600;
  const files: Record<string, Buffer> = {};
  let y = 60;
  let body = "";
  let standins = false;
  const text = (x: number, top: number, size: number, s: string, soft = false) => { body += `<p style="left:${x}px;top:${top}px;font:${soft ? 400 : 500} ${size}px/1.3 Geist;color:${soft ? "#6b665f" : "#1a1714"};white-space:nowrap">${s}</p>`; };
  const image = async (src: string, x: number, top: number, w: number, h: number, radius: number) => {
    const key = `i${Object.keys(files).length}.png`;
    files[key] = await sharp(src).resize(w, h, { fit: "fill", kernel: "lanczos3" }).png({ compressionLevel: 1 }).toBuffer();
    body += `<img src="/${key}" width="${w}" height="${h}" style="left:${x}px;top:${top}px;border-radius:${radius}px">`;
  };
  const titleAt = y;
  y += 110;

  // 1. store size: a phone's search result shows three pictures, each about 110 points wide (330 pixels)
  const firsts = (["ios", "android"] as const).flatMap((p) => (folders[p] ? [{ p, d: DEVICES[p][0]! }] : []));
  let x = 60;
  for (const { p, d } of firsts) {
    const w = 176;
    const h = Math.round((w * d.height) / d.width);
    text(x, y, 24, `${p === "ios" ? "App Store" : "Google Play"}: first three, small`);
    for (const [i, ground] of ["#ffffff", "#000000"].entries()) {
      const bx = x + i * (3 * w + 96);
      body += `<div style="left:${bx}px;top:${y + 50}px;width:${3 * w + 80}px;height:${h + 40}px;background:${ground}"></div>`;
      for (const [k, s] of shotsOf(d).slice(0, 3).entries()) await image(path.join(folders[p]!, d.id, outName(s)), bx + 20 + k * (w + 20), y + 70, w, h, 14);
    }
    x += 2 * (3 * w + 96);
  }
  y += 50 + 40 + Math.round((176 * 2868) / 1320) + 60;

  // 2. everything
  for (const p of ["ios", "android"] as const) {
    const out = folders[p];
    if (!out) continue;
    standins ||= isStandinBuild(out);
    for (const d of DEVICES[p]) {
      const shots = shotsOf(d).filter((s) => existsSync(path.join(out, d.id, outName(s))));
      if (!shots.length) continue;
      const n = d.width > d.height ? 4 : d.shots.length;
      const w = Math.min(Math.floor((W - 120 - (n - 1) * 20) / n), d.frame === "phone" ? 292 : 340);
      const h = Math.round((w * d.height) / d.width);
      text(60, y, 24, `${p}/${d.id} · ${d.width} × ${d.height}${d.layout === "raw" ? " · the app's screen alone, as Google asks for tablets" : ""}`);
      y += 50;
      for (const [i, s] of shots.entries()) await image(path.join(out, d.id, outName(s)), 60 + (i % n) * (w + 20), y + Math.floor(i / n) * (h + 20), w, h, 0);
      y += Math.ceil(shots.length / n) * (h + 20) + 40;
    }
    if (p === "android" && existsSync(path.join(out, FEATURE.file))) {
      text(60, y, 24, "android/feature-graphic · 1024 × 500, full size and small");
      await image(path.join(out, FEATURE.file), 60, y + 50, 1024, 500, 0);
      await image(path.join(out, FEATURE.file), 1124, y + 50, 410, 200, 12);
      y += 50 + 500 + 60;
    }
  }
  text(60, titleAt, 44, "ReplayChess store pictures");
  if (standins) text(760, titleAt + 14, 28, "PREVIEW: the screens inside are stand-ins from the web app and the design boards, not the finished apps", true);
  const { png } = await r.shoot(page(W, y, "#d9d6d0", "", body), W, y, files);
  writeFileSync(file, await sharp(png).png({ compressionLevel: 9 }).toBuffer());
}
