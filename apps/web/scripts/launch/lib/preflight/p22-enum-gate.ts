// P22 · Enum two-release rule (plan §8.1 P22, D22; P13-D1's check-enum-staging.ts). Local: the gate from the previous
// production release (`--enum-since <rev>`; the release PR's labels from PR_LABELS) passes or passes with the
// `enum-staged` warning. That no Vercel production deployment and no production image tag older than the launch SHA's
// migration head exists is read on the dashboards: owner tick.
import { EnumStagingError, checkEnumStaging } from "../../check-enum-staging";
import { tickParts } from "./context";
import { defineCheck, fail, owner, pass, result, type Part } from "./types";

const TICKS = [{ id: "P22.no-older-deployments", what: "no Vercel production deployment and no production image tag older than the launch SHA's migration head exists" }] as const;

export default defineCheck({
  id: "P22",
  title: "Enum two-release rule: check-enum-staging from the previous release; no older production deployment",
  kind: "local",
  ticks: TICKS,
  async run(ctx) {
    const parts: Part[] = [];
    const since = ctx.inputs.enumSince;
    if (!since) parts.push(owner("enum gate", "pass --enum-since <previous production release rev> (and PR_LABELS)"));
    else {
      try {
        const labels = (ctx.env.PR_LABELS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
        const r = checkEnumStaging({ repo: ctx.root, since, labels });
        const values = r.newValues.map((v) => `${v.type}.${v.value}`).join(", ");
        if (r.verdict === "fail") parts.push(fail("enum gate", `new enum value(s) ${values} used by the same release (${r.hits.length} line(s)); stage them or label the PR enum-staged`));
        else parts.push(pass("enum gate", r.verdict === "pass" ? `since ${since}: ok${values ? ` (${values})` : ""}` : `since ${since}: pass with the enum-staged warning (${values})`));
      } catch (err) {
        parts.push(fail("enum gate", err instanceof EnumStagingError ? err.message : String(err)));
      }
    }
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
