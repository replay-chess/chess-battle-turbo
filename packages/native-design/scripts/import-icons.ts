/**
 * Copies the icons named in icons/map.json from an unpacked npm package into icons/.
 * Only needed to add an icon or to raise the version:
 *
 *   npm pack lucide-static@<version>      (compare the integrity with map.json)
 *   pnpm --filter @repo/native-design icons:import <lucide-static folder>
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadIconMap, ROOT } from "../src/icons";

const from = process.argv[2];
if (!from) {
  console.error("usage: import-icons <lucide-static folder>");
  process.exit(2);
}

const map = loadIconMap();
const { version } = JSON.parse(readFileSync(path.join(from, "package.json"), "utf8")) as { version: string };
const want = map.sources.lucide!.version;
if (version !== want) throw new Error(`found lucide ${version}, icons/map.json names ${want}`);

const to = path.join(ROOT, "icons/lucide");
const files = new Set(Object.values(map.icons).map((i) => i.file).filter((f) => f.startsWith("lucide/")).map((f) => path.basename(f)));
for (const f of readdirSync(to)) if (f.endsWith(".svg") && !files.has(f)) rmSync(path.join(to, f));
for (const f of files) writeFileSync(path.join(to, f), readFileSync(path.join(from, "icons", f), "utf8").trimEnd() + "\n");
writeFileSync(path.join(to, "LICENSE"), readFileSync(path.join(from, "LICENSE")));
console.log(`${files.size} icon files`);
