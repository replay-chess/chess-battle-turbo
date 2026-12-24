/** icons/map.json and the assets made from it. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ROOT } from "./paths";
import { parseSvg, type Icon } from "./svg";
import { duplicateKeys } from "./tokens";

export { ROOT } from "./paths";

/** Stroke widths on the 24 grid (spec 7.1). */
export const WEIGHTS = { light: 1.5, row: 1.75, regular: 2, bold: 2.5 } as const;
export type Weight = keyof typeof WEIGHTS;
export const WEIGHT_NAMES = Object.keys(WEIGHTS) as Weight[];

const schema = z.strictObject({
  about: z.string(),
  sources: z.record(z.enum(["lucide", "app"]), z.strictObject({ package: z.string(), version: z.string(), licence: z.string(), integrity: z.string(), note: z.string() })),
  icons: z.record(
    z.string().regex(/^[a-z][A-Za-z0-9]*$/),
    z.strictObject({ file: z.string().regex(/^(lucide|app)\/[a-z0-9-]+\.svg$/), area: z.string(), usage: z.string().min(3), weights: z.array(z.enum(WEIGHT_NAMES as [Weight, ...Weight[]])).min(1) }),
  ),
});
export type IconMap = z.infer<typeof schema>;

export function loadIconMap(): IconMap {
  const text = readFileSync(path.join(ROOT, "icons/map.json"), "utf8");
  const twice = duplicateKeys(text);
  if (twice.length) throw new Error(`icons/map.json: duplicate names: ${twice.join(", ")}`);
  const parsed = schema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`icons/map.json: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** lucide/chevron-left.svg, row -> rc_ic_chevron_left_row. The same name on both platforms. */
export function assetName(file: string, weight: Weight): string {
  const [folder, base] = file.replace(/\.svg$/, "").split("/") as [string, string];
  const prefix = { lucide: "rc_ic_", app: "rc_ic_app_" }[folder]!;
  return prefix + base.replaceAll("-", "_") + (weight === "regular" ? "" : `_${weight}`);
}

export type IconAsset = { name: string; file: string; weight: Weight; icon: Icon };

/** Every picture to write, once, sorted by name. */
export function iconAssets(map: IconMap): IconAsset[] {
  const out = new Map<string, IconAsset>();
  for (const { file, weights } of Object.values(map.icons)) {
    const icon = parseSvg(readFileSync(path.join(ROOT, "icons", file), "utf8"));
    for (const weight of weights) {
      if (!icon.stroke && weight !== "regular") throw new Error(`${file} is filled: only the regular weight exists`);
      out.set(assetName(file, weight), { name: assetName(file, weight), file, weight, icon: icon.stroke ? { ...icon, stroke: { width: WEIGHTS[weight] } } : icon });
    }
  }
  return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}
