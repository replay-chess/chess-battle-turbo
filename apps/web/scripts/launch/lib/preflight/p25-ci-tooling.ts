// P25 · Test and CI tooling from P1 (plan §8.1 P25; testing §4). Local: e2e/quarantine.json has no entry and the
// prod-guard spec exists. Live (GitHub REST, public repository; GITHUB_TOKEN optional for the rate limit): the latest
// nightly.yml run on main concluded success, and P1's interim backup workflow (backup-live.yml) succeeded on each of the
// last 7 nights. Reads only: preflight never triggers or re-runs a workflow. prod-guard against the launch deployment:
// owner tick.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { livePart, tickParts, type PreflightContext } from "./context";
import { defineCheck, fail, owner, pass, result, type Part } from "./types";

export const GITHUB_API = "https://api.github.com";
const TICKS = [{ id: "P25.prod-guard-launch", what: "prod-guard.spec.ts passed against the launch deployment" }] as const;

/** `owner/repo` of the origin remote (GitHub only). */
export function repoSlug(ctx: Pick<PreflightContext, "exec" | "root">): string | null {
  const r = ctx.exec("git", ["remote", "get-url", "origin"], { cwd: ctx.root });
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\s*$/.exec(r.stdout.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

type Run = { conclusion?: string | null; status?: string; created_at?: string };

export function judgeNightly(json: unknown): Part {
  const run = ((json as { workflow_runs?: Run[] } | null)?.workflow_runs ?? [])[0];
  if (!run) return fail("nightly", "no nightly.yml run on main");
  return run.conclusion === "success" ? pass("nightly", `latest run ${run.created_at?.slice(0, 10)} green`) : fail("nightly", `latest run ${run.created_at?.slice(0, 10)}: ${run.conclusion ?? run.status}`);
}

export function judgeBackups(json: unknown, now: Date): Part {
  const runs = ((json as { workflow_runs?: Run[] } | null)?.workflow_runs ?? []).filter((r) => r.created_at && now.getTime() - new Date(r.created_at).getTime() <= 7.5 * 86_400_000);
  const nights = new Set(runs.filter((r) => r.conclusion === "success").map((r) => r.created_at!.slice(0, 10)));
  const failed = runs.filter((r) => r.conclusion && r.conclusion !== "success").length;
  if (failed) return fail("interim backup", `${failed} failed run(s) in the last 7 nights`);
  return nights.size >= 7 ? pass("interim backup", "green on 7 nights") : fail("interim backup", `green on ${nights.size} of the last 7 nights`);
}

export default defineCheck({
  id: "P25",
  title: "P1 tooling: nightly green, quarantine empty, prod-guard on the launch deployment, interim backup 7 nights green",
  kind: "live",
  ticks: TICKS,
  async run(ctx: PreflightContext) {
    const parts: Part[] = [];
    const q = path.join(ctx.root, "apps/web/e2e/quarantine.json");
    const entries = existsSync(q) ? ((JSON.parse(readFileSync(q, "utf8")) as { entries?: unknown[] }).entries ?? []) : null;
    parts.push(entries === null ? fail("quarantine", "apps/web/e2e/quarantine.json missing") : entries.length ? fail("quarantine", `${entries.length} quarantined test(s)`) : pass("quarantine", "empty"));
    parts.push(existsSync(path.join(ctx.root, "apps/web/e2e/specs/prod-guard.spec.ts")) ? pass("prod-guard spec", "present") : fail("prod-guard spec", "apps/web/e2e/specs/prod-guard.spec.ts missing"));
    const slug = repoSlug(ctx);
    if (!slug) parts.push(owner("workflows", "the origin remote is not a GitHub repository"));
    else {
      const headers: Record<string, string> = { accept: "application/vnd.github+json" };
      if (ctx.env.GITHUB_TOKEN) headers.authorization = `Bearer ${ctx.env.GITHUB_TOKEN}`;
      const runs = (wf: string, n: number) => ctx.http(`${GITHUB_API}/repos/${slug}/actions/workflows/${wf}/runs?branch=main&per_page=${n}`, { headers, label: "GitHub" });
      parts.push(
        ...(await livePart("nightly", async () => {
          const r = await runs("nightly.yml", 1);
          return r.status === 200 ? judgeNightly(r.json) : fail("nightly", `GitHub answered HTTP ${r.status}`);
        })),
        ...(await livePart("interim backup", async () => {
          const r = await runs("backup-live.yml", 20);
          return r.status === 200 ? judgeBackups(r.json, ctx.now) : fail("interim backup", `GitHub answered HTTP ${r.status}`);
        })),
      );
    }
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
