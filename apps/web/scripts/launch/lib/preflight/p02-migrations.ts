// P2 · Migration folders against launch/variant.json (plan §6.2 rules 1-5, §8.1 P2; interface check §5).
//   1  every folder the selected variant expects exists, every folder on disk after the 17-folder baseline is in the
//      variant (loadVariant, P13-D1), no contract folder except C3/C3v (OD-14; detected by the `-- kind: contract`
//      marker OR the `_c<N>[v]_` folder name, N34), and no folder name or SQL statement mentions `key_moments`
//      (comments stripped: m5_training names it only in a comment)
//   2  Prisma drift (scripts/db/check-drift.ts) against an EMPTY local shadow database given in SHADOW_DATABASE_URL
//      (loopback only; check-drift refuses anything else)
//   3  rehearsal 0 passed: a K report launch/reports/**/*.json with `{ "rehearsal": "R0", "result": "pass" }`, or the
//      owner tick P2.rehearsal-0
//   4  every post-baseline file that ALTERs an existing table sets `lock_timeout` before its first such ALTER, except
//      the variant's `lockTimeoutWaivers` (20261202100500_m10_billing_order, with its reason)
//   5  a file with `ALTER TYPE … ADD VALUE` contains only ADD VALUE and SET statements
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { BASELINE_MIGRATIONS, VariantError, loadVariant, migrationFolders, migrationsDirOf, type LaunchVariant } from "../variant";
import { tickPart, type PreflightContext } from "./context";
import { defineCheck, fail, owner, pass, result, type Part } from "./types";

/** OD-14: the only contract migrations allowed in the launch set. */
export const ALLOWED_CONTRACT_FOLDERS: readonly string[] = ["20261202100200_c3_user_fk_set_null", "20261202100300_c3v_validate_user_fks"];
const CONTRACT_NAME = /_c\d+v?_/;
const CONTRACT_MARKER = /^--\s*kind:\s*contract\b/im;

/** SQL text without comments; string literals and dollar-quoted bodies are kept intact. */
export function stripSqlComments(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    const n = sql[i + 1];
    if (c === "-" && n === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
      out += " ";
      continue;
    }
    if (c === "'") {
      const start = i++;
      while (i < sql.length && !(sql[i] === "'" && sql[i + 1] !== "'")) i += sql[i] === "'" ? 2 : 1;
      out += sql.slice(start, ++i);
      continue;
    }
    if (c === "$") {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end < 0 ? sql.length : end + tag.length;
        out += sql.slice(i, stop);
        i = stop;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}

/** Top-level statements (split on `;` outside quotes and dollar-quoted bodies), trimmed, non-empty. */
export function splitStatements(sqlNoComments: string): string[] {
  const out: string[] = [];
  let cur = "";
  let i = 0;
  const s = sqlNoComments;
  while (i < s.length) {
    const c = s[i]!;
    if (c === "'") {
      const start = i++;
      while (i < s.length && !(s[i] === "'" && s[i + 1] !== "'")) i += s[i] === "'" ? 2 : 1;
      cur += s.slice(start, ++i);
      continue;
    }
    if (c === "$") {
      const tag = /^\$[A-Za-z_]*\$/.exec(s.slice(i))?.[0];
      if (tag) {
        const end = s.indexOf(tag, i + tag.length);
        const stop = end < 0 ? s.length : end + tag.length;
        cur += s.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (c === ";") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += c;
    i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const ident = (raw: string) => raw.replace(/"/g, "").replace(/^public\./i, "").toLowerCase();

export interface FileRules {
  folder: string;
  contract: boolean;
  keyMoments: boolean;
  /** Rule 4: an ALTER TABLE of a table this file did not create, before any SET lock_timeout. */
  lockTimeoutMissing: boolean;
  /** Rule 5: ADD VALUE together with anything but ADD VALUE / SET statements. */
  addValueMixed: boolean;
}

export function rulesOf(folder: string, sql: string): FileRules {
  const statements = splitStatements(stripSqlComments(sql));
  const created = new Set<string>();
  let lockSet = false;
  let lockTimeoutMissing = false;
  let addValue = false;
  let other = false;
  for (const st of statements) {
    const s = st.replace(/\s+/g, " ");
    if (/^SET (LOCAL )?lock_timeout\b/i.test(s)) lockSet = true;
    const ct = /^CREATE (?:UNLOGGED )?TABLE (?:IF NOT EXISTS )?("?[\w.]+"?(?:\."?\w+"?)?)/i.exec(s);
    if (ct) created.add(ident(ct[1]!));
    const at = /^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?("?[\w.]+"?(?:\."?\w+"?)?)/i.exec(s);
    if (at && !created.has(ident(at[1]!)) && !lockSet) lockTimeoutMissing = true;
    if (/^ALTER TYPE .+ ADD VALUE\b/i.test(s)) addValue = true;
    else if (!/^SET\b/i.test(s)) other = true;
  }
  return {
    folder,
    contract: CONTRACT_NAME.test(folder) || CONTRACT_MARKER.test(sql),
    keyMoments: /key_moments/i.test(folder) || statements.some((st) => /key_moments/i.test(st)),
    lockTimeoutMissing,
    addValueMixed: addValue && other,
  };
}

/** Rules 1, 4, 5 over the tree (rule 1's variant half comes from loadVariant). Pure over a migrations directory. */
export function migrationRuleParts(dir: string, variant: Pick<LaunchVariant, "id" | "lockTimeoutWaivers" | "reasons">): Part[] {
  const baseline = new Set(BASELINE_MIGRATIONS);
  const folders = migrationFolders(dir).filter((f) => !baseline.has(f));
  const rules = folders.map((f) => rulesOf(f, readFileSync(path.join(dir, f, "migration.sql"), "utf8")));
  const parts: Part[] = [];
  const contracts = rules.filter((r) => r.contract).map((r) => r.folder);
  const badContracts = contracts.filter((c) => !ALLOWED_CONTRACT_FOLDERS.includes(c));
  parts.push(badContracts.length ? fail("contract files", `not allowed before launch: ${badContracts.join(", ")}`) : pass("contract files", `only ${contracts.join(", ") || "none"} (OD-14)`));
  const km = rules.filter((r) => r.keyMoments).map((r) => r.folder);
  parts.push(km.length ? fail("key_moments", `mentioned by ${km.join(", ")}`) : pass("key_moments", "no folder or statement"));
  const waivers = new Set(variant.lockTimeoutWaivers);
  const missing = rules.filter((r) => r.lockTimeoutMissing && !waivers.has(r.folder)).map((r) => r.folder);
  const waived = rules.filter((r) => r.lockTimeoutMissing && waivers.has(r.folder)).map((r) => r.folder);
  const unusedWaivers = [...waivers].filter((w) => !rules.some((r) => r.folder === w && r.lockTimeoutMissing));
  if (missing.length) parts.push(fail("lock_timeout", `ALTER TABLE without SET lock_timeout first: ${missing.join(", ")}`));
  else parts.push(pass("lock_timeout", `${folders.length} post-baseline folders${waived.length ? `; waived (variant ${variant.id}, owner confirms at T-21 d): ${waived.join(", ")}` : ""}`));
  if (unusedWaivers.length) parts.push(fail("lock_timeout waivers", `waiver for a file that needs none (remove it): ${unusedWaivers.join(", ")}`));
  const mixed = rules.filter((r) => r.addValueMixed).map((r) => r.folder);
  parts.push(mixed.length ? fail("ADD VALUE alone", `ADD VALUE mixed with other statements: ${mixed.join(", ")}`) : pass("ADD VALUE alone", "every ADD VALUE file holds only ADD VALUE / SET"));
  return parts;
}

function walkJson(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) out.push(...walkJson(p));
    else if (e.endsWith(".json")) out.push(p);
  }
  return out;
}

export function rehearsalPart(ctx: Pick<PreflightContext, "root" | "ticks" | "now">): Part {
  for (const f of walkJson(path.join(ctx.root, "launch/reports"))) {
    try {
      const j = JSON.parse(readFileSync(f, "utf8")) as { rehearsal?: unknown; result?: unknown };
      if (j.rehearsal === "R0" && j.result === "pass") return pass("rehearsal 0", `report ${path.relative(ctx.root, f)}`);
    } catch {
      // not a report
    }
  }
  return tickPart(ctx, "P2.rehearsal-0", "rehearsal 0 (old dump → migrate deploy → backfill dry runs) passed (no launch/reports R0 pass report in the tree)");
}

export function driftPart(ctx: PreflightContext): Part {
  const shadow = ctx.env.SHADOW_DATABASE_URL;
  if (!shadow) return owner("drift", "not run: set SHADOW_DATABASE_URL to an EMPTY local Docker database (check-drift resets it)");
  const r = ctx.exec("pnpm", ["exec", "tsx", "scripts/db/check-drift.ts"], { cwd: ctx.root, env: { SHADOW_DATABASE_URL: shadow }, timeoutMs: 300_000 });
  const lines = `${r.stdout}\n${r.stderr}`
    .replace(/postgres(ql)?:\/\/\S+/gi, "<db-url>")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/DeprecationWarning|trace-deprecation/.test(l));
  const tail = lines.filter((l) => /drift/i.test(l)).at(-1) ?? lines.at(-1) ?? "";
  if (r.status === 0) return pass("drift", tail || "no drift");
  if (r.status === 1) return fail("drift", tail || "drift found");
  return owner("drift", `check-drift could not run (exit ${r.status}): ${tail.slice(0, 160)}`);
}

export default defineCheck({
  id: "P2",
  title: "Migration folders against launch/variant.json (§6.2 rules 1-5)",
  kind: "local",
  ticks: [{ id: "P2.rehearsal-0", what: "rehearsal 0 passed (old dump → migrate deploy → backfill dry runs), when no R0 report is in launch/reports" }],
  async run(ctx) {
    const parts: Part[] = [];
    let variant: LaunchVariant | null = null;
    try {
      variant = await loadVariant({ root: ctx.root });
      parts.push(pass("variant folders", `${variant.id}: ${variant.migrations.length} expected${variant.pendingMigrations.length ? `, pending (later phase): ${variant.pendingMigrations.join(", ")}` : ""}`));
    } catch (err) {
      parts.push(fail("variant folders", err instanceof VariantError ? err.message.replace(/\n\s*-\s*/g, "; ") : String(err)));
    }
    if (variant) parts.push(...migrationRuleParts(migrationsDirOf({ root: ctx.root }), variant));
    parts.push(driftPart(ctx), rehearsalPart(ctx));
    return result(parts);
  },
});
