// P16 · Vercel plan (plan §8.1 P16, D17; HARD BLOCKER). Live, Vercel REST API with VERCEL_API_TOKEN (read):
// `GET /v2/teams/<VERCEL_TEAM_ID>` → billing plan Pro (preflight fails on Hobby whatever else is set: a Hobby team must
// never take live payments), `GET /v9/projects/<VERCEL_PROJECT_ID_PROD>?teamId=…` → Skew Protection on
// (`skewProtectionMaxAge` > 0). The spend cap is a billing-page setting: owner tick.
import { livePart, needEnv, tickParts, type PreflightContext } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

export const VERCEL_API = "https://api.vercel.com";
const TICKS = [{ id: "P16.spend-cap", what: "Vercel team replaychess007: spend management cap set" }] as const;

export function judgeTeam(json: unknown): Part {
  const plan = String((json as { billing?: { plan?: unknown } } | null)?.billing?.plan ?? "unknown").toLowerCase();
  return plan === "pro" || plan === "enterprise" ? pass("plan", plan) : fail("plan", `team plan is ${plan}: Pro is required before live payments (D17)`);
}

export function judgeProject(json: unknown): Part {
  const age = Number((json as { skewProtectionMaxAge?: unknown } | null)?.skewProtectionMaxAge ?? 0);
  return age > 0 ? pass("skew protection", `max age ${age} s`) : fail("skew protection", "off on replay-chess");
}

export default defineCheck({
  id: "P16",
  title: "Vercel team on Pro, Skew Protection on, spend cap set",
  kind: "live",
  hardBlocker: true,
  ticks: TICKS,
  async run(ctx: PreflightContext) {
    const parts: Part[] = await livePart("vercel", async () => {
      const token = needEnv(ctx, "VERCEL_API_TOKEN");
      const team = needEnv(ctx, "VERCEL_TEAM_ID");
      const project = needEnv(ctx, "VERCEL_PROJECT_ID_PROD");
      const headers = { authorization: `Bearer ${token}`, accept: "application/json" };
      const t = await ctx.http(`${VERCEL_API}/v2/teams/${encodeURIComponent(team)}`, { headers, label: "Vercel team" });
      if (t.status !== 200) return fail("plan", `Vercel answered HTTP ${t.status} for the team`);
      const p = await ctx.http(`${VERCEL_API}/v9/projects/${encodeURIComponent(project)}?teamId=${encodeURIComponent(team)}`, { headers, label: "Vercel project" });
      if (p.status !== 200) return [judgeTeam(t.json), fail("skew protection", `Vercel answered HTTP ${p.status} for the project`)];
      return [judgeTeam(t.json), judgeProject(p.json)];
    });
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
