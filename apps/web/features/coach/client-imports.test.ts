// AP-12 (phase-07 plan §5): the coach's client modules import contract TYPES only, so zod never reaches the coach
// chunks. This walks the runtime import graph of every F1 client module (type-only imports and re-exports skipped)
// through the workspace sources and fails on any path to `zod` or to a contract module that builds schemas. The
// production build's bundle check (scripts/check-bundle-budgets.mjs, "no ZodError in client chunks") is the end-to-end
// guard; this one names the offending import at unit-test time.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PKG = resolve(WEB, "../../packages");

const CLIENT_MODULES = [
  "lib/sse.ts",
  "features/coach/coachMachine.ts",
  "features/coach/boardOverlay.ts",
  "components/coach/SanText.tsx",
  "components/billing/RenewSheet.tsx",
  "lib/analytics/coach-events.ts",
  "lib/api/keys/coach.ts",
  // The demo route's data (dev-only route, but it renders the same client components).
  "features/coach/fixtures.ts",
  // The AI permission on the website (docs/native/BACKEND-COMPLIANCE.md C5).
  "lib/coach/ai-provider.ts",
];

/** Runtime import specifiers of a module (drops `import type`, `export type`, and type-only named lists). */
function runtimeImports(src: string): string[] {
  const out: string[] = [];
  // Statements start a line (comment lines start with "//" or " *", so they never match; no comment stripping, which
  // would trip over paths like "api/coach/**" inside comments).
  const re = /^[ \t]*(import|export)\s+(type\s+)?([^'"]*?)\s*from\s*["']([^"']+)["']|^[ \t]*import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm;
  for (const m of src.matchAll(re)) {
    if (m[5]) {
      out.push(m[5]);
      continue;
    }
    if (m[6]) {
      out.push(m[6]);
      continue;
    }
    if (m[2]) continue; // import type … / export type …
    const clause = m[3] ?? "";
    const named = /^\{([\s\S]*)\}$/.exec(clause.trim());
    if (named && named[1]!.split(",").map((s) => s.trim()).filter(Boolean).every((s) => s.startsWith("type "))) continue;
    out.push(m[4]!);
  }
  return out;
}

function resolveSpec(spec: string, from: string): string | null {
  const tryFile = (base: string) => {
    for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
      const file = base + ext;
      if (/\.(ts|tsx|json)$/.test(file) && existsSync(file)) return file;
    }
    return null;
  };
  if (spec.startsWith("@/")) return tryFile(join(WEB, spec.slice(2)));
  if (spec.startsWith(".")) return tryFile(resolve(dirname(from), spec));
  const ws = /^@repo\/([^/]+)(?:\/(.*))?$/.exec(spec);
  if (ws) {
    const [, pkg, sub] = ws;
    if (pkg === "contracts") return tryFile(join(PKG, "contracts/src", sub ?? "index"));
    if (pkg === "chess-analysis") return sub?.startsWith("fixtures/") ? tryFile(join(PKG, "chess-analysis", sub)) : tryFile(join(PKG, "chess-analysis/src", sub ?? "index"));
    if (pkg === "analytics") return tryFile(join(PKG, "analytics/src", sub ?? "index"));
    return null;
  }
  return null; // a package from node_modules (react, next, chess.js, …)
}

function zodPaths(entry: string): string[][] {
  const hits: string[][] = [];
  const seen = new Set<string>();
  const walk = (file: string, path: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (file.endsWith(".json")) return;
    for (const spec of runtimeImports(readFileSync(file, "utf8"))) {
      if (spec === "zod" || spec.startsWith("zod/")) {
        hits.push([...path, spec]);
        continue;
      }
      const next = resolveSpec(spec, file);
      if (next) walk(next, [...path, spec]);
    }
  };
  walk(join(WEB, entry), [entry]);
  return hits;
}

describe("coach client modules: no zod at runtime", () => {
  for (const mod of CLIENT_MODULES) {
    it(mod, () => {
      assert.ok(existsSync(join(WEB, mod)), mod);
      assert.deepEqual(zodPaths(mod), [], `runtime import path to zod from ${mod}`);
    });
  }

  it("the walker sees a runtime contract import (self-test)", () => {
    assert.deepEqual(runtimeImports('import { CoachAsk } from "@repo/contracts/http/coach";\nimport type { X } from "zod";\nimport { type Y } from "y";'), ["@repo/contracts/http/coach"]);
    assert.ok(zodPaths("features/coach/fixtures.test.ts").length > 0, "the fixtures test parses with zod: the walker must find it");
  });
});
