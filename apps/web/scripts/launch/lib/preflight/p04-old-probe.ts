// P4 · Old database probe, read-only (plan §8.1 P4, §8.4; P13-D1's launch/sql/old-db-probe.sql). Runs on OLD_DIRECT_URL
// (the old project; a Neon host needs LAUNCH_ALLOWED_HOSTS and --i-am-in-the-window, owner only). The probe runs
// without ON_ERROR_STOP: a missing table or column loses only its own query and IS drift (§8.4). Preflight prints a
// summary only (server version, migration rows, table count, error count), never the probe's rows (admin references);
// the owner keeps the full output with `apply-roles.ts --read … --out <file outside the repo>`. Drift passes only with
// the owner's tick that the §8.4 transit path is decided.
import { readFileSync } from "node:fs";
import path from "node:path";
import { livePart, tickPart, type PreflightContext } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

export function judgeProbe(r: { status: number; stdout: string; stderr: string }, ctx: Pick<PreflightContext, "ticks" | "now">): Part[] {
  const out = r.stdout.split("\n");
  const server = out.find((l) => l.startsWith("server|"))?.split("|")[2] ?? "?";
  const migrations = out.filter((l) => l.startsWith("migrations_vs_baseline|"));
  const notOk = migrations.filter((l) => !l.endsWith("|ok"));
  const tables = out.filter((l) => l.startsWith("tables|")).length;
  const errors = r.stderr.split("\n").filter((l) => /\bERROR\b/.test(l)).length;
  const summary = `server_version_num ${server}, ${migrations.length} migration rows (${notOk.length} not ok), ${tables} tables`;
  if (r.status !== 0 && errors === 0) return [fail("probe", `psql exit ${r.status}: ${r.stderr.trim().split("\n")[0] ?? ""}`)];
  if (errors === 0 && notOk.length === 0) return [pass("probe", `${summary}; no drift`)];
  const drift = `${errors} failed probe quer${errors === 1 ? "y" : "ies"}, ${notOk.length} migration row(s) not ok: drift (plan §8.4)`;
  const tick = tickPart(ctx, "P4.drift-decided", "the §8.4 transit path is decided for the recorded drift");
  return [{ name: "probe", status: tick.status === "pass" ? "pass" : "fail", detail: `${summary}; ${drift}${tick.status === "pass" ? ` — ${tick.detail}` : ""}` }];
}

export default defineCheck({
  id: "P4",
  title: "Old database probe (read-only): migrations, server version, sizes, drift",
  kind: "live",
  ticks: [{ id: "P4.drift-decided", what: "the old database drifted and the §8.4 transit path is decided (recorded in the window notes)" }],
  async run(ctx) {
    const parts = await livePart("probe", async () => {
      const sql = readFileSync(path.join(ctx.root, "launch/sql/old-db-probe.sql"), "utf8");
      return judgeProbe(ctx.sql("OLD_DIRECT_URL", sql, { stopOnError: false }), ctx);
    });
    return result(parts);
  },
});
