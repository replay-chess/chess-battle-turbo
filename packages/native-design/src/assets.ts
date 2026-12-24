/** Pictures, sounds and pieces that artists drop into art/, sounds/ and pieces/. */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ROOT } from "./paths";
import { readPng } from "./png";

const usage = z.string().min(3);
const artSchema = z.strictObject({ about: z.string(), art: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), z.strictObject({ size: z.number().int(), usage })) });
const soundSchema = z.strictObject({ about: z.string(), opponentGain: z.number(), sounds: z.record(z.string().regex(/^[a-z][A-Za-z0-9]*$/), z.strictObject({ files: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1), usage })) });

const read = (file: string): unknown => JSON.parse(readFileSync(path.join(ROOT, file), "utf8"));
export const loadArt = () => artSchema.parse(read("art/art.json"));
export const loadSounds = () => soundSchema.parse(read("sounds/sounds.json"));

export const PIECES = ["wK", "wQ", "wR", "wB", "wN", "wP", "bK", "bQ", "bR", "bB", "bN", "bP"] as const;
export type Piece = (typeof PIECES)[number];
export const DENSITIES = ["hdpi", "xhdpi", "xxhdpi", "xxxhdpi"] as const;
export const SCALES = ["1x", "2x", "3x"] as const;
export const THEMES = ["light", "dark"] as const;

export type Platform = "ios" | "android";
/** from: relative to packages/native-design. to: the file name inside the app. */
export type Copy = { from: string; to: string };
export type Found = {
  /** Ids that are complete on a platform. */
  art: Record<Platform, Set<string>>;
  sounds: Record<Platform, Set<string>>;
  pieces: Set<Piece>;
  /** Side of the piece pictures in pixels, 0 when there are none. */
  piecePixels: number;
  copies: { artIos: (Copy & { id: string; theme: string; scale: string })[]; artAndroid: (Copy & { density: string })[]; soundIos: Copy[]; soundAndroid: Copy[]; piece: Copy[] };
  missing: string[];
};

export const under = (s: string): string => s.replaceAll("-", "_");

export function findAssets(root = ROOT): Found {
  const has = (f: string) => existsSync(path.join(root, f));
  const either = (dir: string, id: string, tail: string) => [`${dir}/art_${id}_${tail}`, `${dir}/art_${under(id)}_${tail}`].find(has);
  const out: Found = {
    art: { ios: new Set(), android: new Set() },
    sounds: { ios: new Set(), android: new Set() },
    pieces: new Set(),
    piecePixels: 0,
    copies: { artIos: [], artAndroid: [], soundIos: [], soundAndroid: [], piece: [] },
    missing: [],
  };

  for (const id of Object.keys(loadArt().art).sort()) {
    const ios = THEMES.flatMap((theme) =>
      SCALES.map((scale) => {
        const tail = `${theme}${scale === "1x" ? "" : `@${scale}`}.png`;
        return { id, theme, scale, want: `art/ios/art_${id}_${tail}`, from: either("art/ios", id, tail), to: `art_${under(id)}_${tail}` };
      }),
    );
    const android = THEMES.flatMap((theme) =>
      DENSITIES.map((density) => {
        const dir = `art/android/drawable-${density}`;
        return { density, want: `${dir}/art_${id}_${theme}.webp`, from: either(dir, id, `${theme}.webp`), to: `art_${under(id)}_${theme}.webp` };
      }),
    );
    if (ios.every((f) => f.from)) {
      out.art.ios.add(id);
      out.copies.artIos.push(...ios.map((f) => ({ id: f.id, theme: f.theme, scale: f.scale, from: f.from!, to: f.to })));
    } else out.missing.push(...ios.filter((f) => !f.from).map((f) => f.want));
    if (android.every((f) => f.from)) {
      out.art.android.add(id);
      out.copies.artAndroid.push(...android.map((f) => ({ density: f.density, from: f.from!, to: f.to })));
    } else out.missing.push(...android.filter((f) => !f.from).map((f) => f.want));
  }

  for (const { files } of Object.values(loadSounds().sounds)) {
    for (const f of files) {
      const caf = `sounds/caf/${f}.caf`;
      const ogg = `sounds/ogg/${f}.ogg`;
      if (has(caf)) {
        out.sounds.ios.add(f);
        out.copies.soundIos.push({ from: caf, to: `${f}.caf` });
      } else out.missing.push(caf);
      if (has(ogg)) {
        out.sounds.android.add(f);
        out.copies.soundAndroid.push({ from: ogg, to: `${under(f)}.ogg` });
      } else out.missing.push(ogg);
    }
  }

  for (const piece of PIECES) {
    const from = `pieces/png/${piece.toLowerCase()}.png`;
    if (!has(from)) {
      out.missing.push(from);
      continue;
    }
    const { width, height, alpha } = readPng(path.join(root, from));
    if (width !== height || !alpha) throw new Error(`${from} must be square with a transparent background`);
    if (out.piecePixels && out.piecePixels !== width) throw new Error(`${from} is ${width} px, the pieces before it ${out.piecePixels} px: use one size for all twelve`);
    out.piecePixels = width;
    out.pieces.add(piece);
    out.copies.piece.push({ from, to: `piece_${piece.toLowerCase()}.png` });
  }
  return out;
}
