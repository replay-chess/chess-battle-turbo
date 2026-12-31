// P24 · Launch variant (plan §8.1 P24, D20; interface check AD-3…AD-5). Local:
//   - launch/variant.json and every variant file validate against the tree (P13-D1's loader; pending P12 items listed);
//   - the web's production rollout (lib/flags/registry/p13.ts) is exactly the selected variant's flags, and the
//     registry's selected variant equals launch/variant.json (nothing outside the variant is enabled);
//   - every backfill step the variant lists resolves in P13-D2's step registry (apps/web/scripts/launch/lib/
//     backfill-steps.ts) and its script files exist (a step of a later phase may resolve as "not in this tree" only when
//     the variant does not list it: AD-4).
import { existsSync } from "node:fs";
import path from "node:path";
import { P13_PRODUCTION_ROLLOUT } from "../../../../lib/flags/registry/p13";
import { launchVariantOfBuild } from "../../../../config/build/launch-variant.mjs";
import { VariantError, checkAllVariants, loadVariant, type LaunchVariant } from "../variant";
import type { PreflightContext } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

export const BACKFILL_STEPS_MODULE = "apps/web/scripts/launch/lib/backfill-steps.ts";

type StepLike = { id?: unknown } & Record<string, unknown>;

/** The step objects of the registry module, whatever it names its export (an array or an id-keyed record of steps). */
export function stepsOf(mod: Record<string, unknown>): Map<string, StepLike> {
  const out = new Map<string, StepLike>();
  for (const v of Object.values(mod)) {
    const rows = Array.isArray(v) ? v : v && typeof v === "object" ? Object.values(v as Record<string, unknown>) : [];
    for (const row of rows) {
      if (row && typeof row === "object" && typeof (row as StepLike).id === "string" && !out.has((row as StepLike).id as string)) out.set((row as StepLike).id as string, row as StepLike);
    }
  }
  return out;
}

/** Repository paths a step names (string fields that look like a script path), for an existence check. */
export function scriptPathsOf(step: StepLike): string[] {
  const out: string[] = [];
  const visit = (v: unknown) => {
    if (typeof v === "string" && /^[\w@./[\]-]+\.(ts|mts|mjs|js|sql)$/.test(v) && v.includes("/")) out.push(v);
    else if (Array.isArray(v)) v.forEach(visit);
  };
  for (const v of Object.values(step)) visit(v);
  return out;
}

export async function backfillParts(ctx: Pick<PreflightContext, "root" | "importRepo">, v: LaunchVariant): Promise<Part> {
  const mod = await ctx.importRepo<Record<string, unknown>>(BACKFILL_STEPS_MODULE);
  if (!mod) return fail("backfills", `${BACKFILL_STEPS_MODULE} (P13-D2) is not in the tree`);
  const steps = stepsOf(mod);
  const missing = v.backfills.filter((id) => !steps.has(id));
  const noScript: string[] = [];
  for (const id of v.backfills) {
    const s = steps.get(id);
    if (!s) continue;
    for (const p of scriptPathsOf(s)) {
      if (![path.join(ctx.root, p), path.join(ctx.root, "apps/web", p), path.join(ctx.root, "packages/db", p)].some((f) => existsSync(f))) noScript.push(`${id}: ${p}`);
    }
  }
  if (missing.length || noScript.length) return fail("backfills", [missing.length ? `not in the registry: ${missing.join(", ")}` : "", noScript.length ? `script missing: ${noScript.join(", ")}` : ""].filter(Boolean).join("; "));
  return pass("backfills", `${v.backfills.length} steps resolve`);
}

export default defineCheck({
  id: "P24",
  title: "Launch variant matches the merged phases (folders, flags, backfills; nothing outside the variant)",
  kind: "local",
  async run(ctx) {
    const parts: Part[] = [];
    let v: LaunchVariant;
    try {
      v = await loadVariant({ root: ctx.root });
    } catch (err) {
      return result([fail("variant", err instanceof VariantError ? err.message.replace(/\n\s*-\s*/g, "; ") : String(err))]);
    }
    const all = await checkAllVariants({ root: ctx.root });
    const broken = all.filter((c) => c.errors.length > 0 && !c.selected);
    parts.push(pass("variant", `${v.id} selected${v.pendingMigrations.length || v.pendingFlags.length ? `; pending later-phase items: ${[...v.pendingMigrations, ...v.pendingFlags].join(", ")}` : ""}`));
    if (broken.length) parts.push(fail("other variants", broken.map((c) => `${c.id}: ${c.errors[0]}`).join("; ")));
    let built: string;
    try {
      built = launchVariantOfBuild(process.env, ctx.root);
    } catch (err) {
      built = `invalid (${(err as Error).message})`;
    }
    if (built !== v.id) parts.push(fail("rollout", `a build here would use variant ${built} (RC_LAUNCH_VARIANT overrides launch/variant.json) but launch/variant.json selects ${v.id}`));
    else {
      const rollout = [...P13_PRODUCTION_ROLLOUT[v.id]].sort();
      const flags = [...v.flags].sort();
      parts.push(rollout.join(",") === flags.join(",") ? pass("rollout", `${flags.length} flags at 100 % = the variant's`) : fail("rollout", `registry rollout [${rollout.join(", ")}] ≠ variant flags [${flags.join(", ")}]`));
    }
    parts.push(await backfillParts(ctx, v));
    return result(parts);
  },
});
