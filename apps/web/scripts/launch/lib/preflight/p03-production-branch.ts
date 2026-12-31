// P3 · The `production` branch before the window (plan §8.1 P3, §6.3): exactly the 17 baseline migrations, every user
// table empty (P13-D1's launch/sql/target-check.sql, read-only), the four runtime roles with their settings, the
// T-3 d default privileges and pg_stat_statements (compared with packages/db/sql/grants.matrix.json, P13-D3's matrix:
// one source for both). The Neon plan (Launch) and its spend alert are dashboard facts: owner ticks.
import { readFileSync } from "node:fs";
import path from "node:path";
import { livePart, tickParts, type PreflightContext } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

const ROLES = ["replay_app", "replay_realtime", "replay_worker", "replay_backup"] as const;
const TICKS = [
  { id: "P3.neon-launch-plan", what: "Neon project withered-cake-82837167 is on the Launch plan" },
  { id: "P3.neon-spend-alert", what: "Neon spend alert set on the project" },
] as const;

const LETTERS: Record<string, Record<string, string>> = {
  tables: { S: "SELECT", I: "INSERT", U: "UPDATE", D: "DELETE", T: "TRUNCATE", R: "REFERENCES", G: "TRIGGER" },
  sequences: { A: "USAGE", S: "SELECT", U: "UPDATE" },
  functions: { X: "EXECUTE" },
};
const OBJTYPE: Record<string, string> = { r: "tables", S: "sequences", f: "functions" };

interface MatrixSubset {
  roles: Record<string, { settings: string[] }>;
  defaults: Record<string, Record<string, string>>;
}

export function readMatrixSubset(root: string): MatrixSubset {
  return JSON.parse(readFileSync(path.join(root, "packages/db/sql/grants.matrix.json"), "utf8")) as MatrixSubset;
}

export const ROLE_STATE_SQL = `
SELECT 'role|' || r.rolname || '|' || coalesce((SELECT string_agg(c, ',' ORDER BY c) FROM pg_db_role_setting s, unnest(s.setconfig) c
                                                   WHERE s.setrole = r.oid AND s.setdatabase = 0), '')
  FROM pg_roles r WHERE r.rolname IN (${ROLES.map((r) => `'${r}'`).join(", ")});
SELECT 'default|' || g.rolname || '|' || d.defaclobjtype::text || '|' || string_agg(DISTINCT a.privilege_type, ',' ORDER BY a.privilege_type)
  FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace, aclexplode(d.defaclacl) a JOIN pg_roles g ON g.oid = a.grantee
 WHERE (d.defaclnamespace = 0 OR n.nspname = 'public') AND g.rolname IN (${ROLES.map((r) => `'${r}'`).join(", ")})
 GROUP BY g.rolname, d.defaclobjtype;
SELECT 'ext|' || extname FROM pg_extension WHERE extname = 'pg_stat_statements';
`;

/** Compares the role-state output with the matrix (settings exact; default privileges exact; the extension present). */
export function judgeRoleState(stdout: string, m: MatrixSubset): Part[] {
  const parts: Part[] = [];
  const lines = stdout.split("\n").map((l) => l.trim());
  const settings = new Map<string, string>();
  const defaults = new Map<string, string>();
  for (const l of lines) {
    const p = l.split("|");
    if (p[0] === "role" && p.length === 3) settings.set(p[1]!, p[2]!);
    if (p[0] === "default" && p.length === 4) defaults.set(`${p[1]}|${OBJTYPE[p[2]!] ?? `other:${p[2]}`}`, p[3]!);
  }
  const missing = ROLES.filter((r) => !settings.has(r));
  parts.push(missing.length ? fail("roles", `missing: ${missing.join(", ")}`) : pass("roles", "the four runtime roles exist"));
  const wrong = ROLES.filter((r) => settings.has(r) && settings.get(r) !== [...(m.roles[r]?.settings ?? [])].sort().join(","));
  parts.push(wrong.length ? fail("role settings", `differ from grants.matrix.json for ${wrong.join(", ")}`) : pass("role settings", "as grants.matrix.json"));
  const want = new Map<string, string>();
  for (const [type, cell] of Object.entries(m.defaults)) {
    for (const [role, letters] of Object.entries(cell)) {
      want.set(`${role}|${type}`, [...letters].map((l) => LETTERS[type]?.[l] ?? l).sort().join(","));
    }
  }
  const diffs = [...new Set([...want.keys(), ...defaults.keys()])].filter((k) => want.get(k) !== defaults.get(k));
  parts.push(diffs.length ? fail("default privileges", `differ: ${diffs.map((k) => `${k} want ${want.get(k) ?? "none"} has ${defaults.get(k) ?? "none"}`).join("; ")}`) : pass("default privileges", "as grants.matrix.json"));
  parts.push(lines.includes("ext|pg_stat_statements") ? pass("pg_stat_statements", "installed") : fail("pg_stat_statements", "not installed (packages/db/sql/production/extensions.sql at T-3 d)"));
  return parts;
}

export default defineCheck({
  id: "P3",
  title: "Production branch: 17 migrations, empty, roles + settings, default privileges, pg_stat_statements, Launch plan",
  kind: "live",
  ticks: TICKS,
  async run(ctx: PreflightContext) {
    const parts: Part[] = [];
    parts.push(
      ...(await livePart("target check", async () => {
        const sql = readFileSync(path.join(ctx.root, "launch/sql/target-check.sql"), "utf8");
        const r = ctx.sql("PROD_DIRECT_URL", sql);
        if (r.status !== 0) return fail("target check", `psql exit ${r.status}: ${r.stderr.trim().split("\n")[0] ?? ""}`);
        const verdict = /^target_ok\|([tf])$/m.exec(r.stdout)?.[1];
        const failed = [...r.stdout.matchAll(/^(.+)\|f$/gm)].map((x) => x[1]!).filter((n) => n !== "target_ok");
        return verdict === "t" ? pass("target check", "17 baseline migrations, every table empty") : fail("target check", failed.join("; ") || "no verdict row");
      })),
    );
    parts.push(
      ...(await livePart("roles", async () => {
        const r = ctx.sql("PROD_DIRECT_URL", ROLE_STATE_SQL);
        if (r.status !== 0) return fail("roles", `psql exit ${r.status}: ${r.stderr.trim().split("\n")[0] ?? ""}`);
        return judgeRoleState(r.stdout, readMatrixSubset(ctx.root));
      })),
    );
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
