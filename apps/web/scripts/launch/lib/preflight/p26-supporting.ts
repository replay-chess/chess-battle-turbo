// P26 · Supporting phase settings (plan §8.1 P26; orchestrator decision R2: OpenRouter, not Anthropic). Live:
//   - P10's durable email budget reports today's count (`email_budget_days`, read-only on PROD_DIRECT_URL);
//   - the OpenRouter key in OPENROUTER_API_KEY has a credit limit (`GET https://openrouter.ai/api/v1/key`, read; the
//     owner runs preflight once with the prod web key and once with the prod worker key, or ticks the second);
// Local (with the Vercel production names export): the coach breaker's env (COACH_DAILY_BUDGET_FLOOR_USD,
// COACH_BUDGET_PER_MEMBER_USD) is set. Owner ticks: both prod OpenRouter keys limited; OCI PAYG with the $1 budget alert
// and quotas verified (scripts/ops/oci-quotas.sh --check --live, D18).
import { readFileSync } from "node:fs";
import path from "node:path";
import { readNameList } from "../../check-env";
import { livePart, needEnv, tickParts, type PreflightContext } from "./context";
import { defineCheck, fail, owner, pass, result, type Part } from "./types";

export const OPENROUTER_KEY_URL = "https://openrouter.ai/api/v1/key";
export const BREAKER_NAMES = ["COACH_DAILY_BUDGET_FLOOR_USD", "COACH_BUDGET_PER_MEMBER_USD"] as const;
const TICKS = [
  { id: "P26.openrouter-keys-limited", what: "both production OpenRouter keys (prod web, prod worker) have a monthly credit limit" },
  { id: "P26.oci-payg-budget", what: "OCI PAYG: the $1 budget alert is active and quotas are verified (scripts/ops/oci-quotas.sh --check --live)" },
] as const;

export const EMAIL_BUDGET_SQL = `SELECT 'email_budget|' || coalesce((SELECT total FROM email_budget_days WHERE day = (now() AT TIME ZONE 'UTC')::date), 0);`;

export function judgeOpenRouterKey(json: unknown): Part {
  const limit = (json as { data?: { limit?: unknown } } | null)?.data?.limit;
  return typeof limit === "number" && limit > 0 ? pass("openrouter key", `credit limit set (${limit})`) : fail("openrouter key", "OPENROUTER_API_KEY has no credit limit");
}

export default defineCheck({
  id: "P26",
  title: "Supporting settings: email budget, coach breaker env, OpenRouter key limits, OCI PAYG budget and quotas",
  kind: "live",
  ticks: TICKS,
  async run(ctx: PreflightContext) {
    const parts: Part[] = [];
    parts.push(
      ...(await livePart("email budget", async () => {
        const r = ctx.sql("PROD_DIRECT_URL", EMAIL_BUDGET_SQL);
        const n = /^email_budget\|(\d+)$/m.exec(r.stdout)?.[1];
        return r.status === 0 && n !== undefined ? pass("email budget", `today's count ${n}`) : fail("email budget", `could not read email_budget_days: ${r.stderr.trim().split("\n")[0] ?? ""}`);
      })),
    );
    if (!ctx.inputs.vercelNames) parts.push(owner("breaker env", "pass --vercel-names <names-only export>"));
    else {
      const names = readNameList(readFileSync(path.resolve(ctx.inputs.vercelNames), "utf8")).names;
      const missing = BREAKER_NAMES.filter((n) => !names.has(n));
      parts.push(missing.length ? fail("breaker env", `missing on Vercel production: ${missing.join(", ")}`) : pass("breaker env", BREAKER_NAMES.join(", ")));
    }
    parts.push(
      ...(await livePart("openrouter key", async () => {
        const key = needEnv(ctx, "OPENROUTER_API_KEY");
        const r = await ctx.http(OPENROUTER_KEY_URL, { headers: { authorization: `Bearer ${key}`, accept: "application/json" }, label: "OpenRouter" });
        return r.status === 200 ? judgeOpenRouterKey(r.json) : fail("openrouter key", `OpenRouter answered HTTP ${r.status}`);
      })),
    );
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
