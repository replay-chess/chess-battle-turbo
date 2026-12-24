/** brand/brand.json: the logo as vectors, for every size at which the apps draw it. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ROOT } from "./paths";
import { parsePicture, type Picture } from "./svg";

const file = z.string().regex(/^[a-z-]+\.svg$/);
const schema = z.strictObject({
  about: z.string(),
  marks: z.record(z.string().regex(/^[a-z]+$/), z.strictObject({ files: z.union([file, z.strictObject({ light: file, dark: file })]), from: z.number().int(), to: z.number().int().nullable(), usage: z.string().min(3) })),
  launch: z.strictObject({ size: z.number().int(), usage: z.string().min(3) }),
});
export type Brand = z.infer<typeof schema>;
export const loadBrand = (): Brand => schema.parse(JSON.parse(readFileSync(path.join(ROOT, "brand/brand.json"), "utf8")));

/** Android's splash icon: it is drawn on a square of 288 dp and everything outside a circle of 192 dp may be cut. */
export const SPLASH = { canvas: 288, circle: 192 } as const;

/** What one file is called in the apps: brand_small, or brand_full_light and brand_full_dark. */
export const brandAsset = (mark: string, theme?: "light" | "dark"): string => `brand_${mark}${theme ? `_${theme}` : ""}`;

export type BrandPicture = { mark: string; name: string; theme?: "light" | "dark"; source: string; picture: Picture };

export function brandPictures(b = loadBrand()): BrandPicture[] {
  return Object.entries(b.marks).flatMap(([mark, { files }]) => {
    const one = (from: string, theme?: "light" | "dark"): BrandPicture => {
      const source = readFileSync(path.join(ROOT, "brand", from), "utf8");
      const picture = parsePicture(source);
      if (picture.width !== picture.height) throw new Error(`brand/${from} must be square`);
      if (!theme && picture.fills.some((f) => f.gradient || f.color !== "#000000" || f.alpha !== 1)) throw new Error(`brand/${from} is tinted by the apps: it must be plain #000000`);
      return { mark, name: brandAsset(mark, theme), theme, source, picture };
    };
    return typeof files === "string" ? [one(files)] : [one(files.light, "light"), one(files.dark, "dark")];
  });
}
