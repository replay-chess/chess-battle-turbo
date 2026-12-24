/** fonts/fonts.json, and a small reader for the names inside a TrueType file (used by the tests). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ROOT } from "./paths";

const face = z.strictObject({ file: z.string(), postScript: z.string(), fullName: z.string(), weight: z.number(), italic: z.boolean().optional(), android: z.string().regex(/^[a-z][a-z0-9_]*$/) });
const family = z.strictObject({ family: z.string(), source: z.string(), licenceFile: z.string(), faces: z.array(face) });
const schema = z.strictObject({ about: z.string(), families: z.strictObject({ sans: family, mono: family, serif: family }), sha256: z.record(z.string(), z.string().length(64)) });
export type Fonts = z.infer<typeof schema>;
export type Role = keyof Fonts["families"];

export const loadFonts = (): Fonts => schema.parse(JSON.parse(readFileSync(path.join(ROOT, "fonts/fonts.json"), "utf8")));

export type FontInfo = { family: string; fullName: string; postScript: string; weight: number; unitsPerEm: number; lineHeight: number };

/** Family (typographic if present), full and PostScript name, weight class and natural line height of a TTF. */
export function readFontInfo(file: string): FontInfo {
  const b = readFileSync(file);
  const tables = new Map<string, number>();
  for (let i = 0; i < b.readUInt16BE(4); i++) tables.set(b.toString("latin1", 12 + i * 16, 16 + i * 16), b.readUInt32BE(12 + i * 16 + 8));
  const name = tables.get("name")!;
  const strings = name + b.readUInt16BE(name + 4);
  const names = new Map<number, string>();
  for (let i = 0; i < b.readUInt16BE(name + 2); i++) {
    const r = name + 6 + i * 12;
    if (b.readUInt16BE(r) !== 3 || b.readUInt16BE(r + 4) !== 0x409) continue; // Windows, en-US
    const at = strings + b.readUInt16BE(r + 10);
    names.set(b.readUInt16BE(r + 6), Buffer.from(b.subarray(at, at + b.readUInt16BE(r + 8))).swap16().toString("utf16le"));
  }
  const unitsPerEm = b.readUInt16BE(tables.get("head")! + 18);
  const hhea = tables.get("hhea")!;
  const lineHeight = (b.readInt16BE(hhea + 4) - b.readInt16BE(hhea + 6) + b.readInt16BE(hhea + 8)) / unitsPerEm;
  return { family: names.get(16) ?? names.get(1)!, fullName: names.get(4)!, postScript: names.get(6)!, weight: b.readUInt16BE(tables.get("OS/2")! + 4), unitsPerEm, lineHeight };
}
