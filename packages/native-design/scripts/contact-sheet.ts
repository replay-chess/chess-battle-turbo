/**
 * Draws every icon from the generated VectorDrawables on both themes, at 24 and at 96.
 *
 *   pnpm --filter @repo/native-design sheet <output folder>
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { iconAssets, loadIconMap } from "../src/icons";
import { toVectorDrawable, vectorDrawableToSvg } from "../src/svg";
import { loadTokens } from "../src/tokens";
import { parseToken, rgbHex } from "../src/color";

const out = process.argv[2];
if (!out) {
  console.error("usage: contact-sheet <output folder>");
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const icons = iconAssets(loadIconMap());
const color = loadTokens().color;
const COLUMNS = 10;
for (const theme of ["light", "dark"] as const) {
  const bg = `#${rgbHex(parseToken(color.bg![theme]))}`;
  const ink = `#${rgbHex(parseToken(color.text![theme]))}`;
  for (const size of [24, 96]) {
    const w = Math.max(size + 24, size === 96 ? 150 : 48);
    const h = size + (size === 96 ? 44 : 24);
    const cells = icons.map(({ name, icon }, i) => {
      const inner = vectorDrawableToSvg(toVectorDrawable(icon, "sheet")).replace(/<svg[^>]*viewBox="([^"]*)">/, `<svg x="${(w - size) / 2}" y="12" width="${size}" height="${size}" viewBox="$1">`).replaceAll("#000000", ink);
      const label = size === 96 ? `<text x="${w / 2}" y="${h - 10}" font-family="Geist Mono, Menlo" font-size="10" text-anchor="middle" fill="${ink}" opacity=".62">${name.replace("rc_ic_", "")}</text>` : "";
      return `<svg x="${(i % COLUMNS) * w}" y="${Math.floor(i / COLUMNS) * h}" width="${w}" height="${h}">${inner}${label}</svg>`;
    });
    const W = COLUMNS * w;
    const H = Math.ceil(icons.length / COLUMNS) * h;
    const file = path.join(out, `icons-${theme}-${size}.png`);
    await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="${bg}"/>${cells.join("")}</svg>`)).png().toFile(file);
    console.log(file);
  }
}
