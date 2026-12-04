// FIX-C: runs the 2026-12-04 staging fixtures (fixtures/coach/staging.ts) through the verifier and prints, per case,
// whether the verifier rejected or accepted it, and the totals per claim class. `pnpm tsx scripts/staging-fixtures.ts
// [--json out.json] [--quiet]`. The unit test `src/verify/staging.test.ts` asserts the same cases.

import { writeFileSync } from "node:fs";
import { stagingCases, stagingScope, type StagingCase } from "../fixtures/coach/staging";
import { verifySentence } from "../src/verify/index";

export interface StagingRow {
  id: string;
  claim: StagingCase["claim"];
  expect: StagingCase["expect"];
  got: "reject" | "accept";
  rules: string[];
}

export function runStaging(): StagingRow[] {
  return stagingCases().map((c) => {
    const r = verifySentence(c.sentence, stagingScope(c.scope));
    return { id: c.id, claim: c.claim, expect: c.expect, got: r.ok ? "accept" : "reject", rules: r.ok ? [] : [...new Set(r.failures.map((f) => `${f.rule}:${f.reason}`))] };
  });
}

function main(): void {
  const rows = runStaging();
  const quiet = process.argv.includes("--quiet");
  if (!quiet) for (const r of rows) console.log(`${r.got === r.expect ? "ok  " : "MISS"} ${r.id.padEnd(16)} expect ${r.expect.padEnd(6)} got ${r.got.padEnd(6)} ${r.rules.join(" | ").slice(0, 160)}`);
  const falseRows = rows.filter((r) => r.expect === "reject");
  const trueRows = rows.filter((r) => r.expect === "accept");
  console.log(`false claims rejected: ${falseRows.filter((r) => r.got === "reject").length} of ${falseRows.length}`);
  console.log(`correct answers accepted: ${trueRows.filter((r) => r.got === "accept").length} of ${trueRows.length}`);
  const out = process.argv.indexOf("--json");
  if (out > 0 && process.argv[out + 1]) writeFileSync(process.argv[out + 1] as string, JSON.stringify(rows, null, 1));
}

if (process.argv[1]?.endsWith("staging-fixtures.ts")) main();
