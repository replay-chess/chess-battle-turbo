/** Renders icons with sharp (librsvg) and compares pictures. Development and tests only. */
import sharp from "sharp";

/** Alpha channel of an SVG drawn at `size` pixels. */
export async function alpha(svg: string, size: number): Promise<Buffer> {
  return sharp(Buffer.from(svg), { density: (72 * size) / 24 }).resize(size, size).ensureAlpha().extractChannel(3).raw().toBuffer();
}

/** Colours of an SVG in a square box of `size` pixels, on white and then on black, so that transparency counts too. */
export async function colours(svg: string, size: number): Promise<Buffer> {
  const on = (background: string) => sharp(Buffer.from(svg), { density: (72 * size) / 24 }).resize(size, size).flatten({ background }).removeAlpha().raw().toBuffer();
  return Buffer.concat([await on("#FFFFFF"), await on("#000000")]);
}

export type PictureDiff = { max: number; mean: number; ink: number };

/** Largest and mean difference of two alpha pictures (0-255), and how much of the first is covered (0-1). */
export function diff(a: Buffer, b: Buffer): PictureDiff {
  if (a.length !== b.length) throw new Error("pictures differ in size");
  let max = 0;
  let sum = 0;
  let ink = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i]! - b[i]!);
    max = Math.max(max, d);
    sum += d;
    ink += a[i]!;
  }
  return { max, mean: sum / a.length, ink: ink / a.length / 255 };
}
