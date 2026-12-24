// Writes scenarios/ (or, with --check, compares it with what the sources give). `pnpm build` / `pnpm build:check`.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ALIASES, buildAll } from "../src/scenarios/index";

const ROOT = fileURLToPath(new URL("../scenarios/", import.meta.url));
const check = process.argv.includes("--check");

const wanted = new Map<string, string>();
const scenarios = buildAll();
for (const s of scenarios) {
  for (const [file, content] of s.files) wanted.set(join(s.name, file), `${JSON.stringify(content, null, 1)}\n`);
  wanted.set(join(s.name, "index.json"), `${JSON.stringify(s.index(), null, 1)}\n`);
}
wanted.set("index.json", `${JSON.stringify({ v: 1, aliases: ALIASES, scenarios: scenarios.map((s) => ({ name: s.name, extends: s.parent, title: s.title })) }, null, 1)}\n`);

const walk = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [relative(ROOT, join(dir, n))])) : []);
const present = walk(ROOT);
const stale = present.filter((f) => !wanted.has(f));
const changed = [...wanted].filter(([f, text]) => !existsSync(join(ROOT, f)) || readFileSync(join(ROOT, f), "utf8") !== text).map(([f]) => f);

if (check) {
  if (stale.length || changed.length) {
    console.error(`scenarios/ is not up to date: ${changed.length} changed, ${stale.length} stale. Run the build.`);
    for (const f of [...changed, ...stale].slice(0, 20)) console.error(`  ${f}`);
    process.exit(1);
  }
  console.log(`scenarios/ is up to date (${wanted.size} files)`);
} else {
  for (const f of stale) rmSync(join(ROOT, f));
  for (const f of changed) {
    mkdirSync(dirname(join(ROOT, f)), { recursive: true });
    writeFileSync(join(ROOT, f), must(f));
  }
  const bytes = [...wanted.values()].reduce((n, t) => n + Buffer.byteLength(t), 0);
  console.log(`${scenarios.length} scenarios, ${wanted.size} files, ${(bytes / 1024 / 1024).toFixed(1)} MB; ${changed.length} written, ${stale.length} removed`);
}
function must(f: string): string {
  const text = wanted.get(f);
  if (text === undefined) throw new Error(f);
  return text;
}
