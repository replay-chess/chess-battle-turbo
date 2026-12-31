/**
 * Opening the new app to everyone (phase-13 plan §8.3 window step 17, §7.12; S4 activity row `launch.opened`). Three
 * steps, in order, each asked for before it runs:
 *
 *   1. notice   P11's `scripts/system/notice.ts clear --target <t> --via <ssh|gh>`: Edge Config `resolved` and the signed
 *               `system:notice` broadcast (open tabs show "We're back"). Dry run: the same command with `--dry-run`.
 *   2. audit    one `audit_logs` row: category SYSTEM, action `launch.opened`, actor SYSTEM, target `launch/<variant>`,
 *               meta `{ variant, target }` (no PII), through `lib/audit.ts` (P4's builder and PII rules).
 *   3. annotate a PostHog annotation "Launch opened" on the project (`POST <host>/api/projects/<id>/annotations/`), the
 *               marker the "Launch hypercare" dashboard (ops/posthog/launch-hypercare.json) expects.
 *
 *   cd apps/web
 *   pnpm exec tsx scripts/launch/open.ts                                     # DRY RUN: notice.ts --dry-run, the row, the request
 *   pnpm exec tsx scripts/launch/open.ts --apply --via ssh --i-am-in-the-window      # owner, in the window (stage B)
 *
 * `--apply` asks before each step (type the step's name, `notice` / `audit` / `annotate`, or `skip`); `--yes` runs them
 * without asking (only where the runbook says the owner already confirmed). `--skip-notice`, `--skip-annotation` leave a
 * step out (the local stage A run writes the audit row to the rc-p13 database and posts the annotation to a loopback
 * fake, never to PostHog, and leaves the notice to its dry run). The first failing step stops the run (exit 1).
 * Guards: the database host passes D1's guard (loopback, or listed in LAUNCH_ALLOWED_HOSTS; a Neon host also needs
 * --i-am-in-the-window); the PostHog host is https on us.posthog.com / eu.posthog.com / app.posthog.com, or loopback;
 * POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID are required to post and are never printed.
 * Env (names only): DATABASE_URL / DIRECT_URL, LAUNCH_ALLOWED_HOSTS, POSTHOG_PERSONAL_API_KEY, POSTHOG_PROJECT_ID,
 * POSTHOG_API_HOST (default https://us.posthog.com); notice.ts reads its own (VERCEL_API_TOKEN, EDGE_CONFIG_ID,
 * VERCEL_TEAM_ID, OCI_HOST / OCI_DEV_HOST).
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { checkAuditEntry, type AuditEntry } from "@repo/db/audit";
import { audit, type AuditDb } from "../../lib/audit";
import { LAUNCH_OPENED_ACTION } from "./lib/audit-actions";
import { assertDbTargetAllowed, isLoopbackHost, LaunchGuardError } from "./lib/guard";
import { REPO_ROOT, selectedVariantId } from "./lib/variant";

export const STEPS = ["notice", "audit", "annotate"] as const;
export type Step = (typeof STEPS)[number];
export const POSTHOG_ALLOWED_HOSTS: readonly string[] = ["us.posthog.com", "eu.posthog.com", "app.posthog.com"];
export const DEFAULT_POSTHOG_HOST = "https://us.posthog.com";
export const ANNOTATION_CONTENT = "Launch opened";
const NOTICE_SCRIPT = path.join(REPO_ROOT, "apps/web/scripts/system/notice.ts");

/** `exitCode` 2 = refused or usage (nothing ran), 1 = a step failed. */
export class OpenError extends Error {
  constructor(
    message: string,
    readonly exitCode: 1 | 2 = 2,
  ) {
    super(message);
    this.name = "OpenError";
  }
}

export interface Options {
  apply: boolean;
  yes: boolean;
  target: "production" | "dev";
  via: "ssh" | "gh";
  skip: Set<Step>;
}

export function parseArgs(argv: readonly string[]): Options {
  const known = new Set(["--apply", "--yes", "--target", "--via", "--skip-notice", "--skip-annotation", "--i-am-in-the-window"]);
  let target: Options["target"] = "production";
  let via: Options["via"] = "ssh";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!known.has(a)) throw new OpenError(`unknown argument ${a}`);
    if (a === "--target") {
      const v = argv[++i];
      if (v !== "production" && v !== "dev") throw new OpenError("--target takes production or dev");
      target = v;
    }
    if (a === "--via") {
      const v = argv[++i];
      if (v !== "ssh" && v !== "gh") throw new OpenError("--via takes ssh or gh");
      via = v;
    }
  }
  const skip = new Set<Step>();
  if (argv.includes("--skip-notice")) skip.add("notice");
  if (argv.includes("--skip-annotation")) skip.add("annotate");
  if (argv.includes("--yes") && !argv.includes("--apply")) throw new OpenError("--yes only goes with --apply");
  return { apply: argv.includes("--apply"), yes: argv.includes("--yes"), target, via, skip };
}

/** The notice.ts arguments of step 1 (P11's command; `--dry-run` unless applying). */
export function noticeArgs(o: Options): string[] {
  return ["clear", "--target", o.target, "--via", o.via, ...(o.apply ? [] : ["--dry-run"])];
}

/** The audit row of step 2 (checked against P4's PII rules before anything is written). */
export function openedEntry(variant: string, target: Options["target"]): AuditEntry {
  const entry: AuditEntry = { category: "SYSTEM", action: LAUNCH_OPENED_ACTION, actorKind: "SYSTEM", targetType: "launch", targetId: variant, meta: { variant, target } };
  checkAuditEntry(entry, true);
  return entry;
}

/** The PostHog request of step 3 (the key goes in the header only). */
export function annotationRequest(
  env: Record<string, string | undefined>,
  at: Date,
  variant: string,
  content: string = ANNOTATION_CONTENT,
): { url: string; body: string } {
  const raw = (env.POSTHOG_API_HOST || DEFAULT_POSTHOG_HOST).replace(/\/+$/, "");
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new OpenError("POSTHOG_API_HOST is not a URL");
  }
  const host = u.hostname.toLowerCase();
  if (!isLoopbackHost(host)) {
    if (u.protocol !== "https:" || !POSTHOG_ALLOWED_HOSTS.includes(host)) throw new OpenError(`PostHog host ${host} is not allowed (https on ${POSTHOG_ALLOWED_HOSTS.join(", ")}, or loopback)`);
  }
  if (u.username || u.password || (u.pathname !== "/" && u.pathname !== "")) throw new OpenError("POSTHOG_API_HOST must be an origin");
  const project = env.POSTHOG_PROJECT_ID ?? "<POSTHOG_PROJECT_ID>";
  if (env.POSTHOG_PROJECT_ID !== undefined && !/^\d{1,12}$/.test(project)) throw new OpenError("POSTHOG_PROJECT_ID must be a number");
  return {
    url: `${u.origin}/api/projects/${project}/annotations/`,
    body: JSON.stringify({ content: `${content} (${variant})`, date_marker: at.toISOString(), scope: "project", creation_type: "USR" }),
  };
}

export interface Io {
  out(line: string): void;
  err(line: string): void;
  ask?(prompt: string): Promise<string>;
}
const processIo: Io = { out: (l) => process.stdout.write(`${l}\n`), err: (l) => process.stderr.write(`${l}\n`) };

export interface Deps {
  env?: Record<string, string | undefined>;
  io?: Io;
  argvForGuard?: readonly string[];
  runNotice?: (args: string[]) => Promise<number>;
  openDb?: () => Promise<{ db: AuditDb; close: () => Promise<void> }>;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  variant?: string;
}

function runNoticeScript(args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", NOTICE_SCRIPT, ...args], { cwd: path.join(REPO_ROOT, "apps/web"), stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function ttyAsk(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) throw new OpenError("the confirmation needs a terminal (or --yes)");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(prompt);
  } finally {
    rl.close();
  }
}

async function defaultOpenDb(env: Record<string, string | undefined>, argv: readonly string[], io: Io): Promise<{ db: AuditDb; close: () => Promise<void> }> {
  const url = env.DIRECT_URL || env.DATABASE_URL;
  const g = assertDbTargetAllowed(url, { env, argv, label: "DATABASE_URL", lists: ["LAUNCH_ALLOWED_HOSTS"] });
  const { createPrismaClient } = await import("@repo/db");
  const db = createPrismaClient({ datasourceUrl: url! });
  io.out(`  database ${g.host} (${g.kind})`);
  return { db: db as unknown as AuditDb, close: () => db.$disconnect() };
}

export async function main(argv: readonly string[], deps: Deps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const io = deps.io ?? processIo;
  try {
    const o = parseArgs(argv);
    const variant = deps.variant ?? selectedVariantId();
    const at = (deps.now ?? (() => new Date()))();
    // Everything that can be refused is refused before step 1 runs.
    const entry = openedEntry(variant, o.target);
    const req = annotationRequest(env, at, variant);
    if (o.apply && !o.skip.has("annotate") && (!env.POSTHOG_PERSONAL_API_KEY || !env.POSTHOG_PROJECT_ID)) {
      throw new OpenError("posting the annotation needs POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID (or --skip-annotation)");
    }
    io.out(`open: ${o.apply ? "APPLY" : "dry run"}, target ${o.target}, variant ${variant}`);
    const confirm = async (step: Step): Promise<boolean> => {
      if (!o.apply || o.yes) return true;
      const typed = (await (io.ask ?? ttyAsk)(`Type "${step}" to run step ${step}, or "skip": `)).trim();
      if (typed === "skip") return false;
      if (typed !== step) throw new OpenError(`confirmation for ${step} not given: stopping`);
      return true;
    };

    // 1. notice:clear (P11)
    if (o.skip.has("notice")) io.out("1 notice   skipped (--skip-notice)");
    else {
      const args = noticeArgs(o);
      io.out(`1 notice   notice.ts ${args.join(" ")}`);
      if (await confirm("notice")) {
        const code = await (deps.runNotice ?? runNoticeScript)(args);
        if (code !== 0) throw new OpenError(`notice.ts exited ${code}: stopping (nothing else was done)`, 1);
      } else io.out("  skipped by the owner");
    }

    // 2. audit_logs launch.opened
    io.out(`2 audit    audit_logs ${entry.category} ${entry.action} target ${entry.targetType}/${entry.targetId} meta ${JSON.stringify(entry.meta)}`);
    if (o.apply) {
      if (await confirm("audit")) {
        const { db, close } = await (deps.openDb ?? (() => defaultOpenDb(env, deps.argvForGuard ?? process.argv, io)))();
        try {
          await audit(db, entry);
        } finally {
          await close();
        }
        io.out("  written");
      } else io.out("  skipped by the owner");
    } else io.out("  dry run: not written");

    // 3. PostHog annotation
    if (o.skip.has("annotate")) io.out("3 annotate skipped (--skip-annotation)");
    else {
      io.out(`3 annotate POST ${req.url} ${req.body}`);
      if (o.apply) {
        if (await confirm("annotate")) {
          const f = deps.fetchImpl ?? globalThis.fetch;
          const res = await f(req.url, {
            method: "POST",
            redirect: "error",
            headers: { authorization: `Bearer ${env.POSTHOG_PERSONAL_API_KEY}`, "content-type": "application/json" },
            body: req.body,
            signal: AbortSignal.timeout(15_000),
          });
          await res.body?.cancel().catch(() => undefined);
          if (!res.ok) throw new OpenError(`PostHog answered ${res.status}: the annotation was not created (steps 1-2 are done)`, 1);
          io.out("  created");
        } else io.out("  skipped by the owner");
      } else io.out("  dry run: not sent");
    }
    io.out(o.apply ? "open: done" : "open: dry run done; nothing was changed");
    return 0;
  } catch (err) {
    if (err instanceof OpenError || err instanceof LaunchGuardError) {
      io.err(`open: ${err.message}`);
      return err instanceof OpenError ? err.exitCode : 2;
    }
    io.err(`open: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

const isEntry = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(`open failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
