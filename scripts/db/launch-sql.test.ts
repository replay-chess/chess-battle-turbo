// The two launch SQL files are read-only (phase-13 plan §6.4; P13-D1): only SELECT / WITH statements and a fixed set of
// session SETs, no write or DDL keyword anywhere (string literals included: the dynamic query_to_xml strings run as
// SQL), no psql meta-command, and both name exactly the 17 baseline migrations.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BASELINE_MIGRATIONS } from "../../apps/web/scripts/launch/lib/variant";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FILES = ["launch/sql/old-db-probe.sql", "launch/sql/target-check.sql"];
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");

/** SQL without `--` comments (no `--` occurs inside the files' string literals). */
function stripComments(sql: string): string {
  return sql
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join("\n");
}

/** Top-level statements (split on `;` at line ends). */
function statements(sql: string): string[] {
  return stripComments(sql)
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const FORBIDDEN = [
  "INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "TRUNCATE", "CREATE", "ALTER", "DROP", "GRANT", "REVOKE", "COPY",
  "VACUUM", "ANALYZE", "REINDEX", "CLUSTER", "COMMENT", "LOCK", "CALL", "DO", "EXECUTE", "PREPARE", "REFRESH", "NOTIFY",
  "LISTEN", "SECURITY", "RESET", "DISCARD", "IMPORT", "BEGIN", "COMMIT", "ROLLBACK",
];
const FORBIDDEN_FUNCTIONS = [
  "nextval", "setval", "pg_terminate_backend", "pg_cancel_backend", "pg_reload_conf", "pg_read_file", "pg_read_binary_file",
  "pg_ls_dir", "lo_import", "lo_export", "dblink", "pg_stat_statements_reset", "set_config", "pg_advisory_lock",
];
const ALLOWED_SET = new Set(["statement_timeout", "lock_timeout", "default_transaction_read_only", "application_name"]);

describe("launch SQL files are read-only", () => {
  for (const file of FILES) {
    it(`${file}: every statement is a SELECT, a WITH … SELECT or an allowed SET`, () => {
      const stmts = statements(read(file));
      assert.ok(stmts.length >= 5, "the file has statements");
      for (const s of stmts) {
        const head = s.split(/\s+/)[0]!.toUpperCase();
        if (head === "SET") {
          const m = /^SET\s+([a-z_]+)\s*=/i.exec(s);
          assert.ok(m && ALLOWED_SET.has(m[1]!.toLowerCase()), `SET not allowed: ${s.slice(0, 60)}`);
          continue;
        }
        assert.ok(head === "SELECT" || head === "WITH", `statement must be a SELECT: ${s.slice(0, 80)}`);
      }
    });

    it(`${file}: no write/DDL keyword, no unsafe function, no psql meta-command`, () => {
      const sql = stripComments(read(file));
      for (const w of FORBIDDEN) assert.doesNotMatch(sql, new RegExp(`\\b${w}\\b`, "i"), `${w} must not appear`);
      for (const f of FORBIDDEN_FUNCTIONS) assert.doesNotMatch(sql, new RegExp(`\\b${f}\\s*\\(`, "i"), `${f}() must not appear`);
      assert.doesNotMatch(sql, /^\s*\\/m, "no psql meta-commands (the file must run unchanged under any client)");
      assert.doesNotMatch(sql, /\bINTO\b/i, "no SELECT … INTO");
      assert.doesNotMatch(sql, /\bFOR\s+(UPDATE|SHARE|NO\s+KEY|KEY)\b/i, "no row locks");
    });

    it(`${file}: the session is read-only before the first query`, () => {
      const stmts = statements(read(file));
      const firstSelect = stmts.findIndex((s) => !/^SET\b/i.test(s));
      const ro = stmts.findIndex((s) => /^SET\s+default_transaction_read_only\s*=\s*on$/i.test(s));
      assert.ok(ro >= 0 && ro < firstSelect, "SET default_transaction_read_only = on comes first");
    });

    it(`${file}: every dynamic query_to_xml / format string is a SELECT`, () => {
      const sql = stripComments(read(file));
      const dyn = [...sql.matchAll(/format\('([^']*)'/g)].map((m) => m[1]!);
      assert.ok(dyn.length > 0);
      for (const d of dyn) {
        if (/^public\./.test(d) || /^%I\.%I$/.test(d)) continue; // identifier formatting, not SQL
        assert.match(d, /^SELECT /, `dynamic SQL must be a SELECT: ${d}`);
      }
    });

    it(`${file}: lists exactly the 17 baseline migrations`, () => {
      const names = [...new Set([...read(file).matchAll(/'(\d{14}_[a-z0-9_]+)'/g)].map((m) => m[1]!))];
      assert.deepEqual(names, [...BASELINE_MIGRATIONS]);
    });
  }

  it("target-check ends in the target_ok verdict apply-roles parses", () => {
    const sql = read("launch/sql/target-check.sql");
    assert.match(sql, /SELECT 'target_ok', bool_and\(ok\) FROM checks;\s*$/);
    assert.match(sql, /c\.relname <> '_prisma_migrations'/);
  });

  it("the probe names every query in its first column", () => {
    const stmts = statements(read("launch/sql/old-db-probe.sql")).filter((s) => !/^SET\b/i.test(s));
    for (const s of stmts) assert.match(s, /^SELECT '[a-z_]+'( AS probe)?,/, s.slice(0, 80));
  });
});
