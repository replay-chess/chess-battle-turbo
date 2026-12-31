/**
 * Environment checker (phase-13 plan §7.9, §12.1 `check-env` row; interface check N10, R2, R3). Compares the env names
 * the code reads, the env files a service is given and the Vercel production names with the single manifest
 * `REPO/ops/env/manifest.ts`. Prints NAMES ONLY: a value is read into memory only to test emptiness, a value rule
 * (COACH_LLM_PROVIDER=mock, ENGINE=fake, the payment provider's test mode) or the kid list of INTERNAL_API_SECRET, and
 * is never printed, logged or returned.
 *
 *   cd apps/web
 *   pnpm exec tsx scripts/launch/check-env.ts                       # code scan + turbo.json + the OCI examples
 *   pnpm exec tsx scripts/launch/check-env.ts --env-file <path> --service worker --environment production
 *   pnpm exec tsx scripts/launch/check-env.ts --vercel-names <names.txt|names.json> [--environment preview-launch]
 *
 * Checks (each failure names the variable and the rule, exit 1):
 *   code    every `process.env.X` / `process.env["X"]` (and the loader forms `env.X`, `raw.X`, `str(raw, "X")`, …) in the
 *           TS/JS of apps/web, apps/web-socket, apps/analysis-worker and packages/* (tests, e2e, fixtures, node_modules,
 *           dist and build output excluded; comments stripped) is a manifest name or in IGNORED; a retired alias fails
 *           wherever it appears in that code. Names read through a table of names (a loop over a list) are not
 *           detected by the scan; the manifest lists them explicitly.
 *   turbo   turbo.json `globalEnv` holds every manifest name that can change a build, and nothing unknown or retired.
 *   oci     `deploy/oci/.env.socket.example` and `.env.worker.example` (package P13-C) as production examples of their
 *           service. While a file is absent, the app example (`apps/web-socket/.env.example`,
 *           `apps/analysis-worker/.env.example`) is checked instead as a dev example, and the report says so.
 *   files   `--env-file` (repeatable): unknown, retired, forbidden-in-production, not-for-this-environment,
 *           not-for-this-service, missing required names, value rules and the INTERNAL_API_SECRET kid layout.
 *   vercel  `--vercel-names`: a names-only export (one name per line, a JSON array of names, or Vercel's env JSON with
 *           `key` fields; any `value` field is ignored), checked as the web service.
 *   scan    `--scan <dir>` (repeatable) adds a directory to the code scan, e.g. the root launch tooling:
 *           `--scan scripts/ops --scan scripts/db` (their names are in the manifest's launch section).
 *   names   `--names` (repeatable): the same names-only formats, checked for `--service` (default any) and
 *           `--environment` (e.g. the local harness: `cut -d= -f1 stack.env > names.txt`, `--environment dev`).
 *
 * Stage A: run against the local tree, the OCI examples and the harness env names only. Stage B (owner): the real
 * Vercel names export and the rendered OCI env files on the boxes (`cut -d= -f1` is enough; values are not needed).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ENV_ENVIRONMENTS,
  ENV_MANIFEST,
  ENV_SERVICES,
  findEnvEntry,
  FORBIDDEN_IN_PRODUCTION,
  IGNORED,
  INTERNAL_KID_LAYOUT,
  RETIRED_ALIASES,
  turboRequiredNames,
  VALUE_RULES,
  WORKER_FORBIDDEN_KIDS_LAYOUT,
  type EnvEnvironment,
  type EnvService,
} from "../../../../ops/env/manifest";

export const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** The code the production services run (plan §7.9). */
export const SCAN_ROOTS = ["apps/web", "apps/web-socket", "apps/analysis-worker", "packages"] as const;

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "generated", "coverage", "e2e", "test", "tests", "__tests__", "testing", "fixtures", "public"]);
const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const TEST_FILE = /\.(?:test|spec|int\.test)\.[cm]?[jt]sx?$|^playwright(?:\.[\w-]+)?\.config\.[cm]?[jt]s$|\.d\.ts$/;

const NAME = "([A-Z][A-Z0-9_]*[A-Z0-9])";
/** The ways the code reads an env name: process.env (dot, optional chaining, bracket), env/raw objects, loader helpers. */
const READ_PATTERNS: readonly RegExp[] = [
  new RegExp(`\\bprocess\\.env(?:\\?\\.|\\.)${NAME}\\b`, "g"),
  new RegExp(`\\bprocess\\.env\\??\\.?\\[\\s*["'\`]${NAME}["'\`]\\s*\\]`, "g"),
  new RegExp(`\\b(?:env|raw|rawEnv|environment)(?:\\?\\.|\\.)${NAME}\\b`, "g"),
  new RegExp(`\\b(?:env|raw|rawEnv|environment)\\??\\.?\\[\\s*["'\`]${NAME}["'\`]\\s*\\]`, "g"),
  new RegExp(
    `\\b(?:str|int|num|bool|flag|httpUrl|secret|requireEnv|usd|onOff|pick|baseUrl|list|float)\\s*\\(\\s*(?:env|raw|rawEnv|environment|source|input|e)\\s*,\\s*["'\`]${NAME}["'\`]`,
    "g",
  ),
];

export type Level = "fail" | "note";
export interface Finding {
  readonly level: Level;
  /** The check (code, turbo, oci, a file label, vercel). */
  readonly where: string;
  /** Names and rules only, never a value. */
  readonly message: string;
}

// ── Code scan ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Source files under the scan roots, relative to `root`, sorted. */
export function listSourceFiles(root: string, roots: readonly string[] = SCAN_ROOTS): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
      const full = path.join(dir, name);
      const stat = statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (SOURCE_FILE.test(name) && !TEST_FILE.test(name)) out.push(path.relative(root, full));
    }
  };
  for (const r of roots) walk(path.join(root, r));
  return out.sort();
}

/**
 * Removes `//` and block comments, keeping strings and template literals intact (a URL's `//` inside a string stays).
 * Quote strings end at a newline, so a stray apostrophe in JSX text can never swallow more than its line.
 */
export function stripComments(src: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1];
    if (quote) {
      out += c;
      if (c === "\\" && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (c === quote || (c === "\n" && quote !== "`")) quote = null;
      i += 1;
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    out += c;
    i += 1;
  }
  return out;
}

/** The env names a (comment-stripped) source reads, in order of first appearance. */
export function envNamesIn(code: string): string[] {
  const seen = new Set<string>();
  for (const re of READ_PATTERNS) for (const m of code.matchAll(re)) seen.add(m[1]!);
  return [...seen];
}

export interface CodeScan {
  readonly files: number;
  /** name → files that read it */
  readonly names: ReadonlyMap<string, readonly string[]>;
  /** retired alias → files that mention it (any identifier or string occurrence outside comments) */
  readonly retired: ReadonlyMap<string, readonly string[]>;
}

export function scanCode(root: string, roots: readonly string[] = SCAN_ROOTS): CodeScan {
  const files = listSourceFiles(root, roots);
  const names = new Map<string, string[]>();
  const retired = new Map<string, string[]>();
  const retiredRes = Object.keys(RETIRED_ALIASES).map((n) => [n, new RegExp(`\\b${n}\\b`)] as const);
  for (const file of files) {
    const code = stripComments(readFileSync(path.join(root, file), "utf8"));
    for (const name of envNamesIn(code)) names.set(name, [...(names.get(name) ?? []), file]);
    for (const [name, re] of retiredRes) if (re.test(code)) retired.set(name, [...(retired.get(name) ?? []), file]);
  }
  return { files: files.length, names, retired };
}

export function checkCode(scan: CodeScan): Finding[] {
  const out: Finding[] = [];
  for (const [name, files] of scan.retired) {
    out.push({ level: "fail", where: "code", message: `${name} is a retired alias (use ${RETIRED_ALIASES[name]}): ${files.slice(0, 3).join(", ")}` });
  }
  for (const [name, files] of [...scan.names].sort(([a], [b]) => a.localeCompare(b))) {
    if (name in RETIRED_ALIASES || name in IGNORED) continue;
    if (!findEnvEntry(name)) {
      out.push({
        level: "fail",
        where: "code",
        message: `${name} is not in ops/env/manifest.ts (${files.slice(0, 2).join(", ")}): add it to the manifest, or to IGNORED with a reason`,
      });
    }
  }
  return out;
}

// ── turbo.json ────────────────────────────────────────────────────────────────────────────────────────────────────

export function checkTurbo(globalEnv: readonly string[]): Finding[] {
  const out: Finding[] = [];
  const have = new Set(globalEnv);
  for (const name of turboRequiredNames()) {
    if (!have.has(name)) out.push({ level: "fail", where: "turbo", message: `${name} can change a build but is missing from turbo.json globalEnv` });
  }
  for (const name of globalEnv) {
    if (name in RETIRED_ALIASES) out.push({ level: "fail", where: "turbo", message: `${name} is a retired alias (use ${RETIRED_ALIASES[name]})` });
    else if (!(name in IGNORED) && !findEnvEntry(name)) out.push({ level: "fail", where: "turbo", message: `${name} is in globalEnv but not in ops/env/manifest.ts` });
  }
  if (have.size !== globalEnv.length) out.push({ level: "fail", where: "turbo", message: "globalEnv lists a name twice" });
  return out;
}

// ── Env files and name lists ──────────────────────────────────────────────────────────────────────────────────────

/** What check-env keeps of an env file: names, which are empty, and only the values a rule needs (never printed). */
export interface EnvFacts {
  /** Names assigned on an active line. */
  readonly names: ReadonlySet<string>;
  /** Names assigned only on a commented line (`# NAME=`): documented, not set. */
  readonly documented: ReadonlySet<string>;
  /** Active names whose value is empty. */
  readonly empty: ReadonlySet<string>;
  /** Values of the value-rule names only (trimmed, unquoted, lower case). */
  readonly ruleValues: ReadonlyMap<string, string>;
  /** The kids of INTERNAL_API_SECRET, in ring order (kid names only; `(bare)` for a key without a kid). */
  readonly internalKids: readonly string[] | null;
  /** False for a names-only list (Vercel export): emptiness and values are unknown. */
  readonly hasValues: boolean;
}

const ASSIGNMENT = /^\s*(#\s*)?(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
const RULE_NAMES = new Set(VALUE_RULES.map((r) => r.name));

function unquote(raw: string): string {
  const v = raw.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  return v.replace(/\s+#.*$/, "");
}

/** Parses a dotenv-style file. Only facts are kept; key material never leaves this function. */
export function readEnvFacts(text: string): EnvFacts {
  const names = new Set<string>();
  const documented = new Set<string>();
  const empty = new Set<string>();
  const ruleValues = new Map<string, string>();
  let internalKids: string[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = ASSIGNMENT.exec(line);
    if (!m) continue;
    const [, commented, name] = m as unknown as [string, string | undefined, string];
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) continue;
    if (commented) {
      documented.add(name);
      continue;
    }
    names.add(name);
    documented.delete(name);
    const value = unquote(m[3] ?? "");
    if (value === "") empty.add(name);
    else empty.delete(name);
    if (RULE_NAMES.has(name) && value !== "") ruleValues.set(name, value.toLowerCase());
    if (name === "INTERNAL_API_SECRET") {
      internalKids = value === "" ? [] : value.split(",").map((part) => {
        const i = part.indexOf(":");
        return i > 0 ? part.slice(0, i).trim() : "(bare)";
      });
    }
  }
  for (const n of names) documented.delete(n);
  return { names, documented, empty, ruleValues, internalKids, hasValues: true };
}

/** A names-only list: plain lines (first token), a JSON array of names, or Vercel's `{ envs: [{ key }] }` / `[{ key }]`. */
export function readNameList(text: string): EnvFacts {
  const names = new Set<string>();
  const trimmed = text.trim();
  const add = (n: unknown) => {
    if (typeof n === "string" && /^[A-Z][A-Z0-9_]*$/.test(n)) names.add(n);
  };
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const doc = JSON.parse(trimmed) as unknown;
    const rows = Array.isArray(doc) ? doc : Array.isArray((doc as { envs?: unknown }).envs) ? (doc as { envs: unknown[] }).envs : [];
    for (const row of rows) add(typeof row === "string" ? row : (row as { key?: unknown } | null)?.key);
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      const token = line.trim().split(/[\s=]/)[0] ?? "";
      if (!token.startsWith("#")) add(token);
    }
  }
  return { names, documented: new Set(), empty: new Set(), ruleValues: new Map(), internalKids: null, hasValues: false };
}

export interface InputSpec {
  /** Shown in findings (a path relative to the repo, `vercel`, …). */
  readonly label: string;
  readonly environment: EnvEnvironment;
  /** The services this input belongs to; empty = any (no service check, no required check). */
  readonly services: readonly EnvService[];
  /** An example file: names without values (required = the line exists; no value rules, no kid check). */
  readonly example: boolean;
}

const STRICT_ENVS: readonly EnvEnvironment[] = ["production", "preview-launch"];
const RUNTIME_SERVICES = ["web", "socket", "worker"] as const;

function checkKids(kids: readonly string[], service: (typeof RUNTIME_SERVICES)[number], where: string): Finding[] {
  const out: Finding[] = [];
  const layout = INTERNAL_KID_LAYOUT[service];
  const allowed: readonly string[] = [...layout.signs, ...layout.accepts];
  if (kids.length === 0) return [{ level: "fail", where, message: "INTERNAL_API_SECRET is empty" }];
  if (kids[0] !== layout.signs[0]) out.push({ level: "fail", where, message: `INTERNAL_API_SECRET must sign with kid ${layout.signs[0]} first (has ${kids[0]})` });
  for (const kid of kids) {
    if (!allowed.includes(kid)) out.push({ level: "fail", where, message: `INTERNAL_API_SECRET holds kid ${kid}, which the ${service} neither signs with nor accepts` });
  }
  for (const kid of allowed) {
    if (!kids.includes(kid)) out.push({ level: "fail", where, message: `INTERNAL_API_SECRET lacks kid ${kid} (${service}: signs ${layout.signs.join(",")}; accepts ${layout.accepts.join(",")})` });
  }
  if (service === "worker") {
    for (const kid of WORKER_FORBIDDEN_KIDS_LAYOUT) {
      if (kids.includes(kid)) out.push({ level: "fail", where, message: `INTERNAL_API_SECRET: a worker must never hold kid ${kid}` });
    }
  }
  if (new Set(kids).size !== kids.length) out.push({ level: "fail", where, message: "INTERNAL_API_SECRET lists a kid twice" });
  return out;
}

export function checkInput(facts: EnvFacts, spec: InputSpec): Finding[] {
  const out: Finding[] = [];
  const where = spec.label;
  const strict = STRICT_ENVS.includes(spec.environment);
  const fail = (message: string) => out.push({ level: "fail", where, message });
  const all = [...new Set([...facts.names, ...facts.documented])].sort();
  for (const name of all) {
    const active = facts.names.has(name);
    if (name in RETIRED_ALIASES) {
      fail(`${name} is a retired alias (use ${RETIRED_ALIASES[name]})`);
      continue;
    }
    if (name in IGNORED) continue;
    if (strict && active && name in FORBIDDEN_IN_PRODUCTION) {
      fail(`${name} must be absent in ${spec.environment} (${FORBIDDEN_IN_PRODUCTION[name]})`);
      continue;
    }
    const entry = findEnvEntry(name);
    if (!entry) {
      if (!(name in FORBIDDEN_IN_PRODUCTION)) fail(`${name} is not in ops/env/manifest.ts`);
      continue;
    }
    if (strict && active && !entry.environments.includes(spec.environment)) {
      fail(`${name} is not a ${spec.environment} variable (manifest: ${entry.environments.join(", ")})`);
    }
    if (spec.services.length > 0 && !entry.services.some((s) => spec.services.includes(s))) {
      fail(`${name} is not read by ${spec.services.join("/")} (manifest: ${entry.services.join(", ")}); each service holds only its own names`);
    }
  }
  if (spec.environment === "production") {
    for (const service of spec.services) {
      for (const entry of ENV_MANIFEST) {
        if (entry.pattern || !entry.requiredInProduction.includes(service)) continue;
        const missing = !facts.names.has(entry.name) || (facts.hasValues && !spec.example && facts.empty.has(entry.name));
        if (missing) fail(`${entry.name} is required for the ${service} in production but is ${facts.names.has(entry.name) ? "empty" : "missing"}`);
      }
    }
  }
  if (!spec.example) {
    for (const rule of VALUE_RULES) {
      if (!rule.environments.includes(spec.environment)) continue;
      const value = facts.ruleValues.get(rule.name);
      if (value !== undefined && rule.refused.includes(value)) fail(`${rule.name}: value refused in ${spec.environment} (${rule.reason})`);
    }
    const runtime = spec.services.filter((s): s is (typeof RUNTIME_SERVICES)[number] => (RUNTIME_SERVICES as readonly string[]).includes(s));
    if (strict && facts.internalKids && runtime.length === 1) out.push(...checkKids(facts.internalKids, runtime[0]!, where));
  }
  return out;
}

// ── OCI examples (package P13-C) with the fallback ─────────────────────────────────────────────────────────────────

export const OCI_EXAMPLES = [
  { service: "socket", file: "deploy/oci/.env.socket.example", fallback: "apps/web-socket/.env.example" },
  { service: "worker", file: "deploy/oci/.env.worker.example", fallback: "apps/analysis-worker/.env.example" },
] as const;

export function checkOciExamples(root: string): Finding[] {
  const out: Finding[] = [];
  for (const ex of OCI_EXAMPLES) {
    const primary = path.join(root, ex.file);
    if (existsSync(primary)) {
      out.push(...checkInput(readEnvFacts(readFileSync(primary, "utf8")), { label: ex.file, environment: "production", services: [ex.service], example: true }));
      out.push({ level: "note", where: "oci", message: `${ex.file}: checked as the ${ex.service}'s production example` });
      continue;
    }
    const fallback = path.join(root, ex.fallback);
    if (existsSync(fallback)) {
      out.push(...checkInput(readEnvFacts(readFileSync(fallback, "utf8")), { label: ex.fallback, environment: "dev", services: [ex.service], example: true }));
      out.push({ level: "note", where: "oci", message: `${ex.file} is absent: checked the fallback ${ex.fallback} as a dev example (unknown and retired names only)` });
    } else {
      out.push({ level: "note", where: "oci", message: `${ex.file} and ${ex.fallback} are absent: nothing to check for the ${ex.service}` });
    }
  }
  return out;
}

// ── Manifest self-consistency ────────────────────────────────────────────────────────────────────────────────────

export function checkManifest(): Finding[] {
  const out: Finding[] = [];
  const fail = (message: string) => out.push({ level: "fail", where: "manifest", message });
  const seen = new Set<string>();
  for (const e of ENV_MANIFEST) {
    if (seen.has(e.name)) fail(`${e.name} is listed twice`);
    seen.add(e.name);
    if (!e.pattern && !/^[A-Z][A-Z0-9_]*[A-Z0-9]$/.test(e.name)) fail(`${e.name} is not an env name`);
    if (e.name in RETIRED_ALIASES) fail(`${e.name} is both a manifest name and a retired alias`);
    if (e.name in IGNORED) fail(`${e.name} is both a manifest name and IGNORED`);
    if (e.services.length === 0) fail(`${e.name} has no service`);
    if (e.environments.length === 0) fail(`${e.name} has no environment`);
    for (const s of e.services) if (!(ENV_SERVICES as readonly string[]).includes(s)) fail(`${e.name}: unknown service ${s}`);
    for (const v of e.environments) if (!(ENV_ENVIRONMENTS as readonly string[]).includes(v)) fail(`${e.name}: unknown environment ${v}`);
    for (const s of e.requiredInProduction) if (!e.services.includes(s)) fail(`${e.name} is required for ${s} but not read by it`);
    if (e.requiredInProduction.length > 0 && !e.environments.includes("production")) fail(`${e.name} is required in production but not a production variable`);
    if (e.requiredInProduction.length > 0 && e.name in FORBIDDEN_IN_PRODUCTION) fail(`${e.name} is both required and forbidden in production`);
    if (e.name in FORBIDDEN_IN_PRODUCTION && e.environments.includes("production")) fail(`${e.name} is forbidden in production but lists production`);
  }
  for (const rule of VALUE_RULES) if (!findEnvEntry(rule.name)) fail(`value rule ${rule.name} names no manifest entry`);
  return out;
}

// ── CLI ───────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Options {
  root: string;
  envFiles: string[];
  nameLists: string[];
  extraRoots: string[];
  vercelNames: string | null;
  services: EnvService[];
  environment: EnvEnvironment;
  example: boolean;
  code: boolean;
  oci: boolean;
}

export function parseArgs(argv: readonly string[]): Options {
  const o: Options = { root: DEFAULT_ROOT, envFiles: [], nameLists: [], extraRoots: [], vercelNames: null, services: [], environment: "production", example: false, code: true, oci: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--root") o.root = path.resolve(value());
    else if (a === "--env-file") o.envFiles.push(value());
    else if (a === "--vercel-names") o.vercelNames = value();
    else if (a === "--names") o.nameLists.push(value());
    else if (a === "--scan") o.extraRoots.push(value());
    else if (a === "--service") {
      const list = value().split(",").map((s) => s.trim()).filter(Boolean);
      for (const s of list) if (!(ENV_SERVICES as readonly string[]).includes(s)) throw new Error(`--service: unknown service ${s}`);
      o.services = list as EnvService[];
    } else if (a === "--environment") {
      const v = value();
      if (!(ENV_ENVIRONMENTS as readonly string[]).includes(v)) throw new Error(`--environment must be one of ${ENV_ENVIRONMENTS.join(", ")}`);
      o.environment = v as EnvEnvironment;
    } else if (a === "--example") o.example = true;
    else if (a === "--no-code") o.code = false;
    else if (a === "--no-oci") o.oci = false;
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

export interface RunResult {
  readonly findings: readonly Finding[];
  readonly summary: readonly string[];
}

export function run(o: Options): RunResult {
  const findings: Finding[] = [...checkManifest()];
  const summary: string[] = [];
  if (o.code) {
    const scan = scanCode(o.root, [...SCAN_ROOTS, ...o.extraRoots]);
    findings.push(...checkCode(scan));
    summary.push(`code    ${scan.files} files, ${scan.names.size} names read`);
    const turboPath = path.join(o.root, "turbo.json");
    if (existsSync(turboPath)) {
      const globalEnv = (JSON.parse(readFileSync(turboPath, "utf8")) as { globalEnv?: string[] }).globalEnv ?? [];
      findings.push(...checkTurbo(globalEnv));
      summary.push(`turbo   ${globalEnv.length} globalEnv names`);
    }
  }
  if (o.oci) {
    const oci = checkOciExamples(o.root);
    findings.push(...oci);
    summary.push(`oci     ${OCI_EXAMPLES.map((e) => e.service).join(", ")} examples`);
  }
  for (const file of o.envFiles) {
    const facts = readEnvFacts(readFileSync(path.resolve(file), "utf8"));
    const label = path.basename(file);
    findings.push(...checkInput(facts, { label, environment: o.environment, services: o.services, example: o.example }));
    summary.push(`file    ${label}: ${facts.names.size} names (${o.services.join(",") || "any service"}, ${o.environment}${o.example ? ", example" : ""})`);
  }
  for (const file of o.nameLists) {
    const facts = readNameList(readFileSync(path.resolve(file), "utf8"));
    const label = path.basename(file);
    findings.push(...checkInput(facts, { label, environment: o.environment, services: o.services, example: false }));
    summary.push(`names   ${label}: ${facts.names.size} names (${o.services.join(",") || "any service"}, ${o.environment})`);
  }
  if (o.vercelNames) {
    const facts = readNameList(readFileSync(path.resolve(o.vercelNames), "utf8"));
    findings.push(...checkInput(facts, { label: "vercel", environment: o.environment, services: ["web"], example: false }));
    summary.push(`vercel  ${facts.names.size} names (web, ${o.environment})`);
  }
  return { findings, summary };
}

function main(argv: readonly string[]): number {
  let o: Options;
  try {
    o = parseArgs(argv);
  } catch (error) {
    console.error(`check-env: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const { findings, summary } = run(o);
  console.log("check-env (names only; values are never printed)");
  for (const line of summary) console.log(`  ${line}`);
  for (const f of findings.filter((x) => x.level === "note")) console.log(`  note    ${f.message}`);
  const failures = findings.filter((x) => x.level === "fail");
  for (const f of failures) console.log(`FAIL ${f.where}: ${f.message}`);
  console.log(failures.length === 0 ? "check-env: ok" : `check-env: ${failures.length} failure(s)`);
  return failures.length === 0 ? 0 : 1;
}

const isEntry = /scripts[\\/]launch[\\/]check-env\.(ts|js|mjs)$/.test(process.argv[1] ?? "");
if (isEntry) process.exit(main(process.argv.slice(2)));
