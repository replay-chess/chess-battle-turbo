// `rig shots`: pictures to look at with your own eyes. sharp from the web app; no ImageMagick.
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type Sharp from "sharp";
import { print, RigError, webRequire } from "./env";

let lib: typeof Sharp | null = null;
function sharp(input: string | Sharp.SharpOptions): Sharp.Sharp {
  if (!lib) {
    lib = webRequire("sharp") as typeof Sharp;
    lib.concurrency(1);
    lib.cache(false);
  }
  return typeof input === "string" ? lib(input) : lib(input);
}

const LABEL = 44;
const GAP = 24;
const PAPER = { r: 236, g: 236, b: 238, alpha: 1 };

const escape = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function label(text: string, width: number, size = 20): Sharp.OverlayOptions["input"] {
  const max = Math.max(4, Math.floor(width / (size * 0.56)));
  const shown = text.length > max ? `${text.slice(0, Math.ceil(max / 2) - 1)}…${text.slice(-Math.floor(max / 2))}` : text;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${LABEL}"><text x="4" y="${LABEL / 2 + size / 3}" font-family="Menlo, monospace" font-size="${size}" fill="#1c1c1e">${escape(shown)}</text></svg>`,
  );
}

function readable(file: string | undefined): string {
  if (!file) throw new RigError("an image path is missing", 2);
  if (!existsSync(file) || !statSync(file).isFile()) throw new RigError(`no such image: ${file}`);
  return file;
}

const withoutExt = (f: string): string => f.replace(/\.\w+$/, "");

async function size(file: string): Promise<{ w: number; h: number }> {
  const { width, height } = await sharp(file).metadata();
  return { w: width, h: height };
}

/** Shot, reference and difference at one width; no enlarging beyond the wider of the two. */
async function compare(shot: string, ref: string, out: string): Promise<void> {
  const [a, b] = [await size(shot), await size(ref)];
  const w = Math.min(1290, Math.max(a.w, b.w));
  const fit = async (file: string) =>
    sharp(file).flatten({ background: "#ffffff" }).resize({ width: w, kernel: "lanczos3" }).toColourspace("srgb").png().toBuffer({ resolveWithObject: true });
  const [sa, sb] = [await fit(shot), await fit(ref)];
  const h = Math.max(sa.info.height, sb.info.height);
  const raw = async (img: Buffer) =>
    sharp({ create: { width: w, height: h, channels: 3, background: "#ffffff" } }).composite([{ input: img, left: 0, top: 0 }]).removeAlpha().raw().toBuffer();
  const [ra, rb] = [await raw(sa.data), await raw(sb.data)];
  const diff = Buffer.alloc(w * h * 3);
  const shared = Math.min(sa.info.height, sb.info.height);
  let different = 0;
  for (let i = 0; i < w * h; i++) {
    const p = i * 3;
    const d = Math.max(Math.abs(ra[p]! - rb[p]!), Math.abs(ra[p + 1]! - rb[p + 1]!), Math.abs(ra[p + 2]! - rb[p + 2]!));
    const row = Math.floor(i / w);
    if (row >= shared) {
      diff.set([255, 214, 153], p);
      continue;
    }
    // Same pixels: the shot, faded. Different: red, stronger with the difference.
    const grey = 200 + Math.round(((ra[p]! + ra[p + 1]! + ra[p + 2]!) / 3) * 0.2);
    if (d <= 24) diff.set([grey, grey, grey], p);
    else {
      different++;
      const k = Math.min(1, d / 160);
      diff.set([255, Math.round(170 * (1 - k)), Math.round(170 * (1 - k))], p);
    }
  }
  const panels: Array<[string, Sharp.OverlayOptions]> = [
    [`shot ${a.w}×${a.h}  ${path.basename(shot)}`, { input: sa.data }],
    [`reference ${b.w}×${b.h}  ${path.basename(ref)}`, { input: sb.data }],
    ["difference (red), missing area (orange)", { input: diff, raw: { width: w, height: h, channels: 3 } }],
  ];
  await sharp({ create: { width: w * 3 + GAP * 4, height: h + LABEL + GAP * 2, channels: 4, background: PAPER } })
    .composite(panels.flatMap(([text, o], i) => {
      const left = GAP + i * (w + GAP);
      return [{ input: label(text, w, 24), left, top: GAP / 2 }, { ...o, left, top: GAP / 2 + LABEL }];
    }))
    .png()
    .toFile(out);
  print(`OUT=${out}`);
  print(`${((100 * different) / (w * shared)).toFixed(1)} % of the shared area differs; heights at width ${w}: shot ${sa.info.height}, reference ${sb.info.height}`);
}

async function zoom(file: string, box: number[], scale: number, out: string): Promise<void> {
  const [x, y, w, h] = box as [number, number, number, number];
  if (box.length !== 4 || box.some((n) => !Number.isInteger(n) || n < 0) || !w || !h) throw new RigError("usage: rig shots zoom <shot> <x> <y> <w> <h> (whole pixels of the image)", 2);
  const s = await size(file);
  if (x + w > s.w || y + h > s.h) throw new RigError(`the box ends at ${x + w},${y + h} but the image is ${s.w}×${s.h}`, 2);
  if (w * scale > 8000 || h * scale > 8000) throw new RigError("that is larger than 8000 px; use a smaller box or scale", 2);
  await sharp(file).extract({ left: x, top: y, width: w, height: h }).resize({ width: w * scale, height: h * scale, kernel: "nearest" }).png().toFile(out);
  print(`OUT=${out}`);
}

async function sheet(dir: string, columns: number, out: string): Promise<void> {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new RigError(`no such folder: ${dir}`);
  const files = readdirSync(dir)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f) && path.resolve(dir, f) !== path.resolve(out) && !/^(sheet|compare|zoom)[-.]/.test(f))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (!files.length) throw new RigError(`no images in ${dir}`);
  if (files.length > 120) throw new RigError(`${files.length} images are too many for one sheet; use subfolders (at most 120)`);
  const cell = 320;
  const cols = Math.min(columns, files.length);
  const tiles = [];
  for (const f of files) {
    const t = await sharp(path.join(dir, f)).flatten({ background: "#ffffff" }).resize({ width: cell, height: cell * 3, fit: "inside" }).png().toBuffer({ resolveWithObject: true });
    tiles.push({ f, data: t.data, w: t.info.width, h: t.info.height });
  }
  const over: Sharp.OverlayOptions[] = [];
  let top = GAP / 2;
  for (let i = 0; i < tiles.length; i += cols) {
    const row = tiles.slice(i, i + cols);
    row.forEach((t, k) => {
      const left = GAP + k * (cell + GAP);
      over.push({ input: label(withoutExt(t.f), cell, 14), left, top }, { input: t.data, left, top: top + LABEL });
    });
    top += LABEL + Math.max(...row.map((t) => t.h)) + GAP / 2;
  }
  await sharp({ create: { width: GAP + cols * (cell + GAP), height: top + GAP / 2, channels: 4, background: PAPER } }).composite(over).png().toFile(out);
  print(`OUT=${out}`);
  print(`${files.length} images, ${cols} columns`);
}

export async function shots(args: string[], opts: { out?: string; scale: number; columns: number }): Promise<void> {
  const [what, ...rest] = args;
  if (what === "compare") {
    const [shot, ref] = [readable(rest[0]), readable(rest[1])];
    await compare(shot, ref, opts.out ?? path.join(path.dirname(shot), `compare-${withoutExt(path.basename(shot))}.png`));
  } else if (what === "zoom") {
    const shot = readable(rest[0]);
    const box = rest.slice(1).map(Number);
    await zoom(shot, box, opts.scale, opts.out ?? path.join(path.dirname(shot), `zoom-${withoutExt(path.basename(shot))}-${box.join("-")}.png`));
  } else if (what === "sheet") {
    if (!rest[0]) throw new RigError("usage: rig shots sheet <folder>", 2);
    await sheet(rest[0], opts.columns, opts.out ?? path.join(rest[0], "sheet.png"));
  } else throw new RigError("usage: rig shots compare|zoom|sheet …", 2);
}
