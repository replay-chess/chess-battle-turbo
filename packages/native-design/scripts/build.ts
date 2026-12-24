/**
 * Writes the generated Swift, Kotlin, resources and preview CSS from tokens/, icons/, brand/, fonts/, art/, sounds/
 * and pieces/.
 *
 *   pnpm --filter @repo/native-design build           write
 *   pnpm --filter @repo/native-design build:check     fail when a generated file is not up to date
 */
import { buildOutputs, compare, write } from "../src/outputs";

const { outputs, found, icons } = buildOutputs();
let changed = 0;
if (process.argv.includes("--check")) {
  const diff = compare(outputs);
  if (diff.length) {
    for (const d of diff) console.error(`${d.kind.padEnd(8)}${d.file}`);
    console.error("Generated files are not up to date. Run: pnpm --filter @repo/native-design build");
    process.exit(1);
  }
} else changed = write(outputs);

console.log(`${outputs.size} files ${changed ? `(${changed} changed)` : "up to date"}; ${icons} icons`);
const waiting = { art: 0, sounds: 0, pieces: 0 };
for (const m of found.missing) waiting[m.split("/")[0] as keyof typeof waiting]++;
if (found.missing.length) {
  console.log(`Not delivered yet: ${Object.entries(waiting).map(([k, n]) => `${n} ${k}`).join(", ")} files${process.argv.includes("--missing") ? ":" : " (list them with --missing)"}`);
  if (process.argv.includes("--missing")) for (const m of found.missing) console.log(`  ${m}`);
}
