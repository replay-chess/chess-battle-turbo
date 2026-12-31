// P17 · Neon project settings (plan §8.1 P17, D16, §6.7). Live, Neon API with NEON_API_KEY (read) on NEON_PROJECT_ID
// (the new account's `replay-chess` project): history retention exactly 7 days (604800 s); the production project
// holds only `production` and short-lived `rehearsal-*` branches (dev and E2E live in their own project, §6.7) and no
// rehearsal branch older than REHEARSAL_MAX_AGE_DAYS (it is deleted after its rehearsal).
import { livePart, needEnv, type PreflightContext } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

export const NEON_API = "https://console.neon.tech/api/v2";
export const HISTORY_SECONDS = 604_800;
export const REHEARSAL_MAX_AGE_DAYS = 7;

export function judgeProject(json: unknown): Part {
  const s = Number((json as { project?: { history_retention_seconds?: unknown } } | null)?.project?.history_retention_seconds ?? NaN);
  return s === HISTORY_SECONDS ? pass("history", "7 days") : fail("history", `history_retention_seconds is ${Number.isNaN(s) ? "unknown" : s}, needs ${HISTORY_SECONDS}`);
}

export function judgeBranches(json: unknown, now: Date): Part[] {
  const rows = ((json as { branches?: { name?: string; created_at?: string }[] } | null)?.branches ?? []).map((b) => ({ name: b.name ?? "?", created: new Date(b.created_at ?? 0) }));
  const foreign = rows.filter((b) => b.name !== "production" && !b.name.startsWith("rehearsal-")).map((b) => b.name);
  const stale = rows.filter((b) => b.name.startsWith("rehearsal-") && (now.getTime() - b.created.getTime()) / 86_400_000 > REHEARSAL_MAX_AGE_DAYS).map((b) => b.name);
  return [
    rows.some((b) => b.name === "production") ? pass("production branch", "present") : fail("production branch", "no branch named production"),
    foreign.length ? fail("own project", `branches that belong in the dev project (§6.7): ${foreign.join(", ")}`) : pass("own project", "only production and rehearsal-* branches"),
    stale.length ? fail("rehearsal branches", `older than ${REHEARSAL_MAX_AGE_DAYS} d: ${stale.join(", ")}`) : pass("rehearsal branches", "none stale"),
  ];
}

export default defineCheck({
  id: "P17",
  title: "Neon: 7-day history, dev/E2E branches in their own project, no stale rehearsal branch",
  kind: "live",
  async run(ctx: PreflightContext) {
    const parts = await livePart("neon", async () => {
      const key = needEnv(ctx, "NEON_API_KEY");
      const project = needEnv(ctx, "NEON_PROJECT_ID");
      const headers = { authorization: `Bearer ${key}`, accept: "application/json" };
      const p = await ctx.http(`${NEON_API}/projects/${encodeURIComponent(project)}`, { headers, label: "Neon project" });
      if (p.status !== 200) return fail("history", `Neon answered HTTP ${p.status}`);
      const b = await ctx.http(`${NEON_API}/projects/${encodeURIComponent(project)}/branches`, { headers, label: "Neon branches" });
      if (b.status !== 200) return [judgeProject(p.json), fail("own project", `Neon answered HTTP ${b.status} for the branches`)];
      return [judgeProject(p.json), ...judgeBranches(b.json, ctx.now)];
    });
    return result(parts);
  },
});
