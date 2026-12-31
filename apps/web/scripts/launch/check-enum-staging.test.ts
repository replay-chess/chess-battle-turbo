// The enum two-release gate (phase-13 plan D22, §7.11, §12.1; P13-D1). Each case builds a throwaway git repository with
// a "previous release" commit and a "this release" commit, then runs the real gate on it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  addedValues,
  checkEnumStaging,
  declaredValues,
  formatResult,
  isScannedSource,
  parseAddedLines,
  valuePattern,
} from "./check-enum-staging";

const repos: string[] = [];
after(() => repos.forEach((r) => rmSync(r, { recursive: true, force: true })));

const BASE_MIGRATION = `-- CreateEnum
CREATE TYPE "JobKind" AS ENUM ('ANALYZE_GAME', 'HOUSEKEEPING');
CREATE TYPE "GameMode" AS ENUM ('ONLINE', 'BOT');
`;

function git(repo: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd: repo, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: repo, GIT_CONFIG_NOSYSTEM: "1" } as unknown as NodeJS.ProcessEnv },
  );
}

function write(repo: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), text);
}

/** A repo whose first commit (tag `prev`) has the base migration; `release` files form the second commit. */
function repoWith(release: Record<string, string>, opts: { commit?: boolean } = {}): string {
  const repo = mkdtempSync(path.join(tmpdir(), "p13-enum-"));
  repos.push(repo);
  git(repo, "init", "-q", "-b", "main");
  write(repo, "packages/db/prisma/migrations/20260101000000_init/migration.sql", BASE_MIGRATION);
  write(repo, "apps/web/lib/jobs.ts", `export const KINDS = ["ANALYZE_GAME", "HOUSEKEEPING"] as const;\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "previous release");
  git(repo, "tag", "prev");
  for (const [f, t] of Object.entries(release)) write(repo, f, t);
  if (opts.commit !== false) {
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "--allow-empty", "-m", "this release");
  }
  return repo;
}

const M_BACKUP = { "packages/db/prisma/migrations/20261216100000_m13a_jobkind_backup/migration.sql": `SET lock_timeout = '5s';\n\nALTER TYPE "JobKind" ADD VALUE IF NOT EXISTS 'BACKUP';\n` };

describe("check-enum-staging", () => {
  it("a new value written as 'X' by TypeScript in the same release fails, with file and line", () => {
    const repo = repoWith({ ...M_BACKUP, "apps/analysis-worker/src/jobs/backup.ts": `// writer\nexport const kind = 'BACKUP';\n` });
    const r = checkEnumStaging({ repo, since: "prev" });
    assert.deepEqual(r.newValues, [{ type: "JobKind", value: "BACKUP", file: Object.keys(M_BACKUP)[0] }]);
    assert.equal(r.verdict, "fail");
    assert.deepEqual(r.hits.map((h) => `${h.file}:${h.line}`), ["apps/analysis-worker/src/jobs/backup.ts:2"]);
    assert.match(formatResult(r), /FAIL: JobKind\.BACKUP written in apps\/analysis-worker\/src\/jobs\/backup\.ts:2/);
  });

  it('"X", `X`, Kind.X and <Type>.X count too; an edited existing file counts only for its added lines', () => {
    const repo = repoWith({
      ...M_BACKUP,
      "apps/web/lib/jobs.ts": `export const KINDS = ["ANALYZE_GAME", "HOUSEKEEPING", "BACKUP"] as const;\n`,
      "apps/web/lib/a.ts": "export const a = `BACKUP`;\n",
      "packages/db/src/b.ts": "import { JobKind } from '@prisma/client';\nexport const b = JobKind.BACKUP;\n",
      "packages/db/src/c.ts": "export const c = $Enums.JobKind.BACKUP; // generated enum object\n",
      "packages/db/src/d.ts": "export const d = Kinds.BACKUPS; export const e = 'BACKUP_DONE';\n",
    });
    const r = checkEnumStaging({ repo, since: "prev" });
    assert.deepEqual(r.hits.map((h) => h.file).sort(), ["apps/web/lib/a.ts", "apps/web/lib/jobs.ts", "packages/db/src/b.ts", "packages/db/src/c.ts"]);
  });

  it("the label enum-staged turns the failure into a pass with a warning", () => {
    const repo = repoWith({ ...M_BACKUP, "apps/analysis-worker/src/jobs/backup.ts": `export const kind = "BACKUP";\n` });
    const r = checkEnumStaging({ repo, since: "prev", labels: ["db-contract", "enum-staged"] });
    assert.equal(r.verdict, "pass-with-warning");
    assert.equal(r.hits.length, 1);
    assert.match(formatResult(r), /pass with warning: label enum-staged/);
    assert.equal(checkEnumStaging({ repo, since: "prev", labels: ["enum-stage"] }).verdict, "fail");
  });

  it("a value the previous release already had (CREATE TYPE or ADD VALUE) is not new", () => {
    const repo = repoWith({
      "packages/db/prisma/migrations/20261216100000_m13x/migration.sql": `ALTER TYPE "JobKind" ADD VALUE IF NOT EXISTS 'HOUSEKEEPING';\n`,
      "apps/web/lib/h.ts": `export const h = "HOUSEKEEPING";\n`,
    });
    const r = checkEnumStaging({ repo, since: "prev" });
    assert.deepEqual(r.newValues, []);
    assert.equal(r.verdict, "pass");
  });

  it("the same label on another enum type is a different value", () => {
    const repo = repoWith({
      "packages/db/prisma/migrations/20261216100000_m13x/migration.sql": `ALTER TYPE "GameMode" ADD VALUE 'HOUSEKEEPING';\n`,
      "apps/web/lib/h.ts": `export const h = GameMode.HOUSEKEEPING;\n`,
    });
    const r = checkEnumStaging({ repo, since: "prev" });
    assert.deepEqual(r.newValues.map((v) => `${v.type}.${v.value}`), ["GameMode.HOUSEKEEPING"]);
    assert.equal(r.verdict, "fail");
  });

  it("TypeScript under prisma/, tests, e2e, fixtures and test helpers does not count", () => {
    const repo = repoWith({
      ...M_BACKUP,
      "packages/db/prisma/seed.ts": `export const s = 'BACKUP';\n`,
      "apps/analysis-worker/src/jobs/backup.test.ts": `kind: 'BACKUP'\n`,
      "apps/web/e2e/specs/x.spec.ts": `'BACKUP'\n`,
      "apps/analysis-worker/src/testing/s3-fake.ts": `'BACKUP'\n`,
      "packages/contracts/src/internal/test/jobs.ts": `'BACKUP'\n`,
      "apps/web/lib/x.d.ts": `type K = 'BACKUP';\n`,
      "docs/x.md": `'BACKUP'\n`,
    });
    const r = checkEnumStaging({ repo, since: "prev" });
    assert.equal(r.newValues.length, 1);
    assert.deepEqual(r.hits, []);
    assert.equal(r.verdict, "pass");
  });

  it("--worktree counts uncommitted and untracked files; without it only commits count", () => {
    const repo = repoWith({ ...M_BACKUP, "apps/web/lib/w.ts": `export const w = 'BACKUP';\n` }, { commit: false });
    assert.equal(checkEnumStaging({ repo, since: "prev" }).verdict, "pass");
    const r = checkEnumStaging({ repo, since: "prev", worktree: true });
    assert.equal(r.newValues.length, 1);
    assert.deepEqual(r.hits.map((h) => `${h.file}:${h.line}`), ["apps/web/lib/w.ts:1"]);
  });

  it("refuses a revision that does not exist or looks like an option", () => {
    const repo = repoWith({});
    assert.throws(() => checkEnumStaging({ repo, since: "no-such-tag" }), /git rev-parse failed/);
    assert.throws(() => checkEnumStaging({ repo, since: "--output=/tmp/x" }), /--since must be a git revision/);
  });
});

describe("parsers", () => {
  it("addedValues / declaredValues read quoted and bare types, IF NOT EXISTS and comments", () => {
    const sql = `-- ALTER TYPE "X" ADD VALUE 'COMMENTED';\nALTER TYPE public."JobKind" ADD VALUE IF NOT EXISTS 'BACKUP';\nalter type Mood add value 'it''s';\n/* ALTER TYPE "Y" ADD VALUE 'BLOCK' */`;
    assert.deepEqual(addedValues(sql), [
      { type: "JobKind", value: "BACKUP" },
      { type: "Mood", value: "it's" },
    ]);
    assert.deepEqual(declaredValues(`CREATE TYPE "Role" AS ENUM ('USER',\n 'ADMIN');`), [
      { type: "Role", value: "USER" },
      { type: "Role", value: "ADMIN" },
    ]);
  });

  it("parseAddedLines keeps file and new line numbers of + lines only", () => {
    const diff = ["diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts", "@@ -3,0 +4,2 @@", "+one", "+two", "@@ -10 +12 @@", "-old", "+new", "+++ /dev/null"].join("\n");
    assert.deepEqual(parseAddedLines(diff), [
      { file: "x.ts", line: 4, text: "one" },
      { file: "x.ts", line: 5, text: "two" },
      { file: "x.ts", line: 12, text: "new" },
    ]);
  });

  it("isScannedSource and valuePattern", () => {
    assert.equal(isScannedSource("apps/web/lib/a.ts"), true);
    assert.equal(isScannedSource("apps/web/app/x/page.tsx"), true);
    assert.equal(isScannedSource("packages/db/prisma/seed.ts"), false);
    assert.equal(isScannedSource("apps/web/lib/a.int.test.ts"), false);
    const re = valuePattern({ type: "JobKind", value: "BACKUP" });
    assert.ok(re.test("x === 'BACKUP'") && re.test("JobKind.BACKUP") && re.test("SessionKind.BACKUP"));
    assert.ok(!re.test("'BACKUPS'") && !re.test("JobKind.BACKUPS") && !re.test("BACKUP_ENABLED"));
  });
});
