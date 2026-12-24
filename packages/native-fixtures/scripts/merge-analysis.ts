// Merges engine output files into data/analysis.json (sorted keys, one game per line): tsx scripts/merge-analysis.ts a.json b.json
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const target = new URL("../data/analysis.json", import.meta.url);
const read = (path: string | URL): Record<string, unknown> => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
const all = Object.assign(existsSync(target) ? read(target) : {}, ...process.argv.slice(2).map(read)) as Record<string, unknown>;
const lines = Object.keys(all)
  .sort()
  .map((id) => `${JSON.stringify(id)}: ${JSON.stringify(all[id])}`);
writeFileSync(target, `{\n${lines.join(",\n")}\n}\n`);
console.log(`${lines.length} games`);
