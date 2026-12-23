/**
 * The enum two-release gate (phase-13 plan D22, §7.11 `gate` job, §12.1; P13-D1). Read-only: git only.
 *
 * A value added to a Postgres enum by a migration in this release (`ALTER TYPE "T" ADD VALUE 'X'`) must not be written
 * by TypeScript in the same release: an image that writes `X` can run against a database that does not have it yet
 * (a rollback of the migration step, a replica, the old image during the switch). So:
 *
 *   1. the release's migration files are `git diff --name-only <since>..HEAD -- packages/db/prisma/migrations`;
 *   2. the values they add are every `ADD VALUE 'X'` (per enum type), minus the values the migrations at <since>
 *      already had (`CREATE TYPE … AS ENUM (…)` or an earlier `ADD VALUE`): re-adding a known value is no new value;
 *   3. each new value is looked up in the lines this release ADDS to TypeScript sources outside any `prisma/` directory
 *      (tests, e2e, fixtures and test helpers excluded: they do not ship), as `'X'`, `"X"`, `` `X` ``, `Kind.X` or
 *      `<Type>.X`;
 *   4. any hit fails the gate, unless the release carries the label `enum-staged` (`--labels`, or PR_LABELS): the
 *      author attests the value is not written yet (e.g. the writer ships behind an off switch, as BACKUP with
 *      BACKUP_ENABLED=false on dev); the gate then passes with a warning listing every hit.
 *
 *   pnpm --filter web exec tsx scripts/launch/check-enum-staging.ts --since <last production tag> [--labels a,b]
 *       [--worktree] [--json] [--repo <dir>]
 *
 * --worktree also counts uncommitted and untracked files (local use before a commit). Exit 0 = pass (also with the
 * label warning), 1 = fail, 2 = usage or git error.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MIGRATIONS_PATH = "packages/db/prisma/migrations";
export const STAGED_LABEL = "enum-staged";

export interface EnumValue {
  type: string;
  value: string;
}
export interface NewEnumValue extends EnumValue {
  file: string;
}
export interface Hit {
  type: string;
  value: string;
  file: string;
  line: number;
  text: string;
}
export interface EnumStagingResult {
  since: string;
  /** Uncommitted and untracked files counted too. */
  worktree: boolean;
  migrationFiles: string[];
  newValues: NewEnumValue[];
  hits: Hit[];
  labelled: boolean;
  verdict: "pass" | "pass-with-warning" | "fail";
}

export class EnumStagingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnumStagingError";
  }
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, "");
}

const IDENT = String.raw`(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))`;

/** Every `ALTER TYPE "T" ADD VALUE [IF NOT EXISTS] 'X'` of a migration. */
export function addedValues(sql: string): EnumValue[] {
  const re = new RegExp(String.raw`ALTER\s+TYPE\s+(?:${IDENT}\.)?${IDENT}\s+ADD\s+VALUE\s+(?:IF\s+NOT\s+EXISTS\s+)?'((?:[^']|'')+)'`, "gi");
  return [...stripSqlComments(sql).matchAll(re)].map((m) => ({ type: (m[3] ?? m[4])!, value: m[5]!.replace(/''/g, "'") }));
}

/** Every value an SQL text declares: `CREATE TYPE "T" AS ENUM (…)` plus its `ADD VALUE`s. */
export function declaredValues(sql: string): EnumValue[] {
  const clean = stripSqlComments(sql);
  const out: EnumValue[] = [];
  const create = new RegExp(String.raw`CREATE\s+TYPE\s+(?:${IDENT}\.)?${IDENT}\s+AS\s+ENUM\s*\(([^)]*)\)`, "gi");
  for (const m of clean.matchAll(create)) {
    const type = (m[3] ?? m[4])!;
    for (const v of m[5]!.matchAll(/'((?:[^']|'')+)'/g)) out.push({ type, value: v[1]!.replace(/''/g, "'") });
  }
  return [...out, ...addedValues(clean)];
}

const TS_FILE = /\.(ts|tsx|mts|cts)$/;
/** Paths whose code never ships: Prisma's own directory, tests, e2e, fixtures, test helpers, dependencies, builds. */
export function isScannedSource(file: string): boolean {
  if (!TS_FILE.test(file) || file.endsWith(".d.ts")) return false;
  const segs = file.split("/");
  const excludedDir = ["prisma", "node_modules", "e2e", "test", "tests", "__tests__", "testing", "fixtures", "dist", ".next", "generated"];
  if (segs.slice(0, -1).some((s) => excludedDir.includes(s) || s.startsWith(".next"))) return false;
  return !/\.(test|spec|int\.test)\.(ts|tsx|mts|cts)$/.test(file);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The literal forms of one value in TypeScript. */
export function valuePattern(v: EnumValue): RegExp {
  const x = escapeRe(v.value);
  const ident = /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.value);
  const forms = [`'${x}'`, `"${x}"`, `\`${x}\``];
  if (ident) forms.push(String.raw`\b[A-Za-z0-9_]*Kind\.${x}\b`, String.raw`\b${escapeRe(v.type)}\.${x}\b`);
  return new RegExp(forms.join("|"));
}

export interface AddedLine {
  file: string;
  line: number;
  text: string;
}

/** `+` lines of a unified diff with -U0, with their new-file line numbers. */
export function parseAddedLines(diff: string): AddedLine[] {
  const out: AddedLine[] = [];
  let file: string | null = null;
  let next = 0;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("+++ ")) {
      file = raw === "+++ /dev/null" ? null : raw.replace(/^\+\+\+ b\//, "");
      continue;
    }
    if (raw.startsWith("--- ")) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      next = Number(hunk[1]);
      continue;
    }
    if (file && raw.startsWith("+")) {
      out.push({ file, line: next, text: raw.slice(1) });
      next++;
    }
  }
  return out;
}

export interface GitRunner {
  (args: string[]): string;
}

export function gitRunner(repo: string): GitRunner {
  return (args) => {
    try {
      return execFileSync("git", args, { cwd: repo, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      const msg = err instanceof Error && "stderr" in err ? String((err as { stderr: unknown }).stderr).trim() : String(err);
      throw new EnumStagingError(`git ${args[0]} failed: ${msg.split("\n")[0]}`);
    }
  };
}

export function checkEnumStaging(opts: { repo: string; since: string; labels?: readonly string[]; worktree?: boolean; git?: GitRunner }): EnumStagingResult {
  const git = opts.git ?? gitRunner(opts.repo);
  const since = opts.since;
  if (!/^[A-Za-z0-9._/@^~-]+$/.test(since) || since.startsWith("-")) throw new EnumStagingError("--since must be a git revision");
  git(["rev-parse", "--verify", "--quiet", `${since}^{commit}`]);
  const range = opts.worktree ? [since] : [`${since}..HEAD`];

  // 1. The release's migration files.
  const changed = new Set(
    git(["diff", "--name-only", "--diff-filter=AMR", ...range, "--", MIGRATIONS_PATH]).split("\n").filter(Boolean),
  );
  if (opts.worktree) {
    for (const f of git(["ls-files", "--others", "--exclude-standard", "--", MIGRATIONS_PATH]).split("\n").filter(Boolean)) changed.add(f);
  }
  const migrationFiles = [...changed].filter((f) => f.endsWith(".sql")).sort();
  const readNew = (f: string) => (opts.worktree ? readFileSync(path.join(opts.repo, f), "utf8") : git(["show", `HEAD:${f}`]));

  // 2. Values they add, minus the values known at <since>.
  const known = new Set<string>();
  for (const f of git(["ls-tree", "-r", "--name-only", since, "--", MIGRATIONS_PATH]).split("\n").filter((x) => x.endsWith(".sql"))) {
    for (const v of declaredValues(git(["show", `${since}:${f}`]))) known.add(`${v.type}\u0000${v.value}`);
  }
  const newValues: NewEnumValue[] = [];
  const seen = new Set<string>();
  for (const f of migrationFiles) {
    for (const v of addedValues(readNew(f))) {
      const key = `${v.type}\u0000${v.value}`;
      if (known.has(key) || seen.has(key)) continue;
      seen.add(key);
      newValues.push({ ...v, file: f });
    }
  }

  // 3. The TypeScript lines this release adds.
  const hits: Hit[] = [];
  if (newValues.length > 0) {
    const added = parseAddedLines(git(["diff", "-U0", "--no-color", "--diff-filter=AMR", ...range, "--", "."])).filter((l) => isScannedSource(l.file));
    if (opts.worktree) {
      for (const f of git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter((x) => x && isScannedSource(x))) {
        const abs = path.join(opts.repo, f);
        if (!existsSync(abs)) continue;
        readFileSync(abs, "utf8").split("\n").forEach((text, i) => added.push({ file: f, line: i + 1, text }));
      }
    }
    for (const v of newValues) {
      const re = valuePattern(v);
      for (const l of added) if (re.test(l.text)) hits.push({ type: v.type, value: v.value, file: l.file, line: l.line, text: l.text.trim().slice(0, 160) });
    }
  }

  const labelled = (opts.labels ?? []).map((l) => l.trim()).includes(STAGED_LABEL);
  const verdict = hits.length === 0 ? "pass" : labelled ? "pass-with-warning" : "fail";
  return { since, worktree: Boolean(opts.worktree), migrationFiles, newValues, hits, labelled, verdict };
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

function parseCli(argv: readonly string[]): { since: string; labels: string[]; worktree: boolean; json: boolean; repo: string } {
  let since: string | undefined;
  let labels: string[] = (process.env.PR_LABELS ?? "").split(",").filter(Boolean);
  let worktree = false;
  let json = false;
  let repo = REPO_ROOT;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new EnumStagingError(`${a} needs a value`);
      return v;
    };
    if (a === "--since") since = val();
    else if (a === "--labels") labels = val().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--worktree") worktree = true;
    else if (a === "--json") json = true;
    else if (a === "--repo") repo = path.resolve(val());
    else throw new EnumStagingError(`unknown argument ${a}`);
  }
  if (!since) throw new EnumStagingError("--since <revision> is required (the last production tag)");
  return { since, labels, worktree, json, repo };
}

export function formatResult(r: EnumStagingResult): string {
  const lines = [
    `enum two-release gate: ${r.since}..${r.worktree ? "working tree" : "HEAD"} · ${r.migrationFiles.length} migration file(s) changed · ${r.newValues.length} new enum value(s)`,
  ];
  for (const v of r.newValues) lines.push(`  new ${v.type}.${v.value} (${v.file})`);
  for (const h of r.hits) lines.push(`  ${r.labelled ? "warn" : "FAIL"}: ${h.type}.${h.value} written in ${h.file}:${h.line}  ${h.text}`);
  if (r.verdict === "pass") lines.push("pass: no new enum value is written by TypeScript in this release");
  else if (r.verdict === "pass-with-warning") lines.push(`pass with warning: label ${STAGED_LABEL} attests the value(s) above are not written yet`);
  else lines.push(`FAIL: ship the value one release before its writer, or label the PR ${STAGED_LABEL} if the writer is switched off`);
  return lines.join("\n");
}

async function main(argv: readonly string[]): Promise<number> {
  let cli: ReturnType<typeof parseCli>;
  try {
    cli = parseCli(argv);
  } catch (err) {
    console.error(`check-enum-staging: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  try {
    const r = checkEnumStaging({ repo: cli.repo, since: cli.since, labels: cli.labels, worktree: cli.worktree });
    console.log(cli.json ? JSON.stringify(r, null, 2) : formatResult(r));
    return r.verdict === "fail" ? 1 : 0;
  } catch (err) {
    console.error(`check-enum-staging: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
