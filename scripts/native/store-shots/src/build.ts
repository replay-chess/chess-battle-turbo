// Raw shots in, finished pictures out, plus build.json with everything `check` needs later.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ART, sharp } from "./env";
import { artBox, finish, gapToArt, shrink, type Renderer } from "./render";
import { DEVICES, FEATURE, GROUND, outName, rawNames, shotsOf, type Device, type PlatformId, type Shot } from "./spec";
import { MARKER } from "./standins";
import { featureGraphic, plan, storePicture, type ArtBox, type Box } from "./template";

export interface Entry {
  device: string;
  shot: number | "feature";
  file: string;
  raw: string | null;
  rawSha: string | null;
  sha: string;
  /** Resize factor of the raw shot and of the 3D object. Above 1 would be blown up. */
  scale: number;
  artScale: number;
  text: (Box & { text: string })[];
  /** Smallest distance in pixels between the letters and the 3D object. */
  gap: number | null;
  art: Box | null;
  screen: Box | null;
}
export interface Manifest { platform: PlatformId; standins: boolean; input: string; entries: Entry[] }

export const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex").slice(0, 16);

export function findRaw(input: string, d: Device, s: Shot): string | null {
  for (const n of rawNames(s)) {
    const f = path.join(input, d.id, n);
    if (existsSync(f)) return f;
  }
  return null;
}

export const isStandin = (input: string): boolean => existsSync(path.join(input, MARKER));

export async function build(platform: PlatformId, input: string, out: string, r: Renderer, only?: string): Promise<Manifest> {
  const m: Manifest = { platform, standins: isStandin(input), input, entries: [] };
  const boxes = new Map<string, ArtBox>();
  for (const d of DEVICES[platform]) {
    if (only && only !== d.id) continue;
    mkdirSync(path.join(out, d.id), { recursive: true });
    for (const s of shotsOf(d)) {
      const raw = findRaw(input, d, s)!;
      const bytes = readFileSync(raw);
      const file = path.join(d.id, outName(s));
      const e: Entry = { device: d.id, shot: s.n, file, raw: path.relative(input, raw), rawSha: sha(bytes), sha: "", scale: 1, artScale: 0, text: [], gap: null, art: null, screen: { x: 0, y: 0, w: d.width, h: d.height } };
      let png: Buffer;
      if (d.layout === "raw") png = await finish(bytes, "#000");
      else {
        const artFile = path.join(ART, `art_${s.art.id}_${s.ground}.png`);
        if (!existsSync(artFile)) throw new Error(`no 3D art ${artFile}; make it with art/render.sh`);
        if (!boxes.has(artFile)) boxes.set(artFile, await artBox(artFile));
        const p = plan(d, s, boxes.get(artFile)!);
        const f = p.frame;
        const flat = await sharp(bytes).flatten({ background: "#000" }).toColourspace("srgb").png({ compressionLevel: 1 }).toBuffer();
        const files = { "raw.png": await shrink(flat, f.screenW, f.screenH), "art.png": await shrink(artFile, p.art.w, p.art.h) };
        const shot = await r.shoot(storePicture(d, s, p), d.width, d.height, files);
        png = await finish(shot.png, GROUND[s.ground].bg);
        e.scale = f.screenW / d.width;
        e.artScale = p.art.w / boxes.get(artFile)!.px;
        e.text = shot.boxes;
        e.gap = await gapToArt(files["art.png"], p.art, shot.boxes);
        e.art = p.artVisible;
        e.screen = { x: f.screenX, y: f.screenY, w: f.screenW, h: Math.min(f.screenH, d.height - f.screenY) };
      }
      e.sha = sha(png);
      writeFileSync(path.join(out, file), png);
      m.entries.push(e);
    }
  }
  if (platform === "android" && (!only || only === "feature")) {
    mkdirSync(out, { recursive: true });
    const scene = path.join(ART, "feature_scene.png");
    const shot = await r.shoot(featureGraphic(), FEATURE.width, FEATURE.height, { "scene.png": await shrink(scene, FEATURE.width, FEATURE.height) });
    const png = await finish(shot.png, GROUND.brass.bg);
    writeFileSync(path.join(out, FEATURE.file), png);
    m.entries.push({ device: "feature", shot: "feature", file: FEATURE.file, raw: null, rawSha: null, sha: sha(png), scale: 1, artScale: 0.5, text: shot.boxes, gap: null, art: null, screen: null });
  }
  if (!only) writeFileSync(path.join(out, "build.json"), JSON.stringify(m, null, 1));
  if (!only && platform === "android") {
    const lines = shotsOf(DEVICES.android[0]!).map((s) => `${s.n}\t${s.alt}`);
    writeFileSync(path.join(out, "alt-text.txt"), `${lines.join("\n")}\nfeature graphic\t${FEATURE.alt}\n`);
  }
  return m;
}

export function isStandinBuild(out: string): boolean {
  const f = path.join(out, "build.json");
  return existsSync(f) && (JSON.parse(readFileSync(f, "utf8")) as Manifest).standins;
}
