// AP-12 for the coach screens (phase-07 plan §5 "Bundle rule"): the P7-F2 client modules import contract TYPES only
// (constants from `@repo/contracts/limits`, which builds no schema, are fine), never `zod`, and the one dynamic import
// of the zod frame union sits behind `process.env.NODE_ENV !== "production"`, which production builds drop. The walk
// follows the coach's own modules (features/coach, components/coach, the demo route); app modules outside them
// (the board, the shell, lib/api) are covered end to end by the build's "no ZodError in client chunks" check
// (scripts/check-bundle-budgets.mjs). P7-F1's client-imports.test.ts covers the F1 modules the same way.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const F2_CLIENT_MODULES = [
  "features/coach/CoachScreen.tsx",
  "features/coach/CoachPanel.tsx",
  "features/coach/CoachConversation.tsx",
  "features/coach/CoachBubble.tsx",
  "features/coach/UserBubble.tsx",
  "features/coach/CoachComposer.tsx",
  "features/coach/SuggestedQuestions.tsx",
  "features/coach/ExplainCard.tsx",
  "features/coach/CoachStarter.tsx",
  "features/coach/CoachEmptyIntro.tsx",
  "features/coach/ThinkingRow.tsx",
  "features/coach/EngineLineNote.tsx",
  "features/coach/CoachLimitNote.tsx",
  "features/coach/CoachAnswerActions.tsx",
  "features/coach/CoachReportMenu.tsx",
  "features/coach/AiPermissionDialog.tsx",
  "features/coach/ai-permission.ts",
  "features/coach/NewAnswerChip.tsx",
  "features/coach/WhatIfMarker.tsx",
  "features/coach/useCoachStream.ts",
  "features/coach/useCoachDraft.ts",
  "features/coach/useCoachKeys.ts",
  "app/dev/ui/coach/CoachDemo.tsx",
  "app/dev/ui/coach/demo-script.ts",
];

/** The coach's own folders: the walk follows imports into these only. */
const OWN = ["features/coach/", "components/coach/", "app/dev/ui/coach/"];

/** Static runtime import specifiers (type-only imports and lists dropped; dynamic imports are checked separately). */
function staticRuntimeImports(src: string): string[] {
  const out: string[] = [];
  const re = /^[ \t]*(import|export)\s+(type\s+)?([^'"]*?)\s*from\s*["']([^"']+)["']|^[ \t]*import\s*["']([^"']+)["']/gm;
  for (const m of src.matchAll(re)) {
    if (m[5]) {
      out.push(m[5]);
      continue;
    }
    if (m[2]) continue;
    const named = /^\{([\s\S]*)\}$/.exec((m[3] ?? "").trim());
    if (named && named[1]!.split(",").map((s) => s.trim()).filter(Boolean).every((s) => s.startsWith("type "))) continue;
    out.push(m[4]!);
  }
  return out;
}

function resolveOwn(spec: string, from: string): string | null {
  const base = spec.startsWith("@/") ? join(WEB, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const file = base + ext;
    if (/\.(ts|tsx)$/.test(file) && existsSync(file)) {
      const rel = relative(WEB, file);
      return OWN.some((d) => rel.startsWith(d)) ? file : null;
    }
  }
  return null;
}

function resolveAny(spec: string, from: string): string | null {
  const base = spec.startsWith("@/") ? join(WEB, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  for (const ext of ["", ".ts", ".tsx"]) if (/\.(ts|tsx)$/.test(base + ext) && existsSync(base + ext)) return base + ext;
  return null;
}

function problems(entry: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const walk = (file: string, path: string[]) => {
    if (seen.has(file) || (path.length > 1 && /\.test\.tsx?$/.test(file))) return;
    seen.add(file);
    for (const spec of staticRuntimeImports(readFileSync(file, "utf8"))) {
      if (spec === "zod" || spec.startsWith("zod/")) found.push([...path, spec].join(" → "));
      else if (spec.startsWith("@repo/contracts/") && spec !== "@repo/contracts/limits") found.push([...path, spec].join(" → "));
      const next = resolveOwn(spec, file);
      if (next) walk(next, [...path, relative(WEB, next)]);
    }
  };
  walk(join(WEB, entry), [entry]);
  return found;
}

describe("coach screens: contract types only at runtime (AP-12)", () => {
  for (const mod of F2_CLIENT_MODULES) {
    it(mod, () => {
      assert.ok(existsSync(join(WEB, mod)), mod);
      assert.deepEqual(problems(mod), [], `runtime import of zod or a schema module from ${mod}`);
    });
  }

  it("the only dynamic import of the zod union is the development frame check; lazy UI chunks are coach code", () => {
    for (const mod of F2_CLIENT_MODULES) {
      const src = readFileSync(join(WEB, mod), "utf8");
      const dynamic = [...src.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!);
      for (const spec of dynamic) {
        if (spec === "@repo/contracts/http/coach") {
          assert.equal(mod, "features/coach/useCoachStream.ts", `${mod} imports the zod union`);
          const at = src.indexOf('await import("@repo/contracts/http/coach")');
          const guard = src.lastIndexOf('if (process.env.NODE_ENV !== "production") {', at);
          assert.ok(guard >= 0 && at - guard < 200, "the import sits right inside the NODE_ENV guard");
          continue;
        }
        assert.ok(!spec.startsWith("@repo/contracts/") && spec !== "zod", `${mod}: dynamic import of ${spec}`);
        const target = resolveAny(spec, join(WEB, mod));
        assert.ok(target, `${mod}: ${spec} resolves`);
        assert.deepEqual(problems(relative(WEB, target)), [], `${mod} → ${spec}`);
      }
    }
  });

  it("the walker finds a runtime schema import (self-test)", () => {
    assert.deepEqual(staticRuntimeImports('import { CoachAsk } from "@repo/contracts/http/coach";\nimport type { X } from "zod";\nimport { type Y } from "y";'), [
      "@repo/contracts/http/coach",
    ]);
    assert.ok(problems("features/coach/useCoachStream.test.ts").length > 0, "the stream test parses frames with zod: the walker must see it");
  });
});
