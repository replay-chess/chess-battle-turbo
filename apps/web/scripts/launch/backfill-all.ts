/**
 * The launch backfills in order (phase-13 plan §6.5, §8.3 steps 9 and 16-19, D14, D20; AD-4; P13-D2).
 *
 *   pnpm --filter web exec tsx scripts/launch/backfill-all.ts                    # dry run: every step's count, no write
 *   pnpm --filter web exec tsx scripts/launch/backfill-all.ts --apply            # step by step, `apply? (yes)` each
 *
 * For each step of the selected variant (launch/variant.json; `--variant` overrides) in the plan's order it prints the
 * step's count, runs the scripts' own dry runs, asks `apply? (yes)`, runs the scripts with `--apply`, then runs the
 * plan's verification query, and STOPS at the first failure (a script exit code ≠ 0, a failed verification, a "no").
 * Resume after a fix with `--from <step>`.
 *
 * Options
 *   --phase window|after-open|all   which part of §6.5 (default window = steps 1-15; after-open = 16-19 at T+60 min)
 *   --from <step> / --only a,b      start at / restrict to steps (ids of lib/variant.ts BACKFILL_STEP_IDS)
 *   --target-env NAME               the target's URL variable (default PROD_DIRECT_URL); its host must be loopback or
 *                                   listed in BACKFILL_ALLOWED_HOSTS; a Neon host also needs --i-am-in-the-window
 *   --script-dry-runs               the dry run also runs every script's own dry run (slower)
 *   --lessons-reviewed-by <name>    the chess-accuracy sign-off for the lesson build (step 9)
 *   --health-url <url>              the deployed web's /api/health (lessons --publish on a non-loopback target)
 *   --revalidate-url <origin>       the deployment serving the target: steps 7-9 purge their catalogue cache tags there
 *                                   (INT-R; INTERNAL_API_SECRET of that deployment). https on a non-loopback target,
 *                                   loopback on a loopback target (a rehearsal never purges a live site)
 *   --label <name> --report-dir <d> report launch/reports/<label>.json (counts and statuses only)
 *   --variant full|early|launch-a
 *   Stage A (loopback targets only; refused on any other host):
 *   --yes-to <step,…|all>           answers `apply? (yes)` for the scripted local rehearsal
 *   --upstream <loopback url> [--provider-fixture <file>]  the payment provider's stand-in (the upstream mock),
 *                                   seeded from synthetic-old-db's provider fixture
 *   --posthog <loopback url>        the PostHog sink (step 19)
 *   --r2-dir <dir outside the repo> the R2 stand-in for explanations-to-r2 (step 8)
 *
 * On a loopback target the steps whose outside party has no local stand-in (Clerk) are reported `outside-party` and not
 * run. On a non-loopback target a step whose script refuses a listed production host (`windowBlocked`) stops the run
 * BEFORE anything is written. Exit 0 every selected step ok (or skipped by rule), 1 a step failed or was declined,
 * 2 usage/guard.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LaunchGuardError } from "./lib/guard";
import { BACKFILL_STEP_IDS, loadVariant, REPO_ROOT, VARIANT_IDS, type BackfillStepId, type LaunchVariant, type VariantId } from "./lib/variant";
import { openDb, redactUrls, resolveTarget, type DbTarget } from "./lib/db-target";
import { askYes, DEFAULT_REPORT_DIR, fmtMs, isoNow, safeText, writeReport } from "./lib/report";
import { stepsForVariant, type BackfillStep, type StepCommand, type StepContext } from "./lib/backfill-steps";
import { assertOutsideRepo } from "./lib/pg-tools";
import { localMockEnv, seedUpstreamMock } from "./lib/provider-dodo";
import { SYNTHETIC_PRODUCTS } from "./synthetic-old-db";

type Env = Record<string, string | undefined>;

export type StepStatus = "ok" | "dry-run" | "not-in-variant" | "outside-party" | "skipped-by-option" | "failed" | "declined" | "blocked" | "needs-option" | "missing-script" | "not-reached";

export interface StepReport {
  status: StepStatus;
  order: number;
  phase: string;
  count?: Record<string, number>;
  verify?: Record<string, number>;
  ms?: number;
  reason?: string;
}

export interface RunCommandResult {
  code: number;
  tail: string[];
}

export interface BackfillAllOptions {
  apply: boolean;
  yesTo: ReadonlySet<string>;
  phase: "window" | "after-open" | "all";
  from?: BackfillStepId;
  only?: ReadonlySet<BackfillStepId>;
  targetEnv?: string;
  variant?: VariantId;
  scriptDryRuns: boolean;
  lessonsReviewedBy: string | null;
  healthUrl: string | null;
  /** Origin for the catalogue steps' INT-R purge (`--revalidate-url`; P13-K defect D-K3). */
  revalidateUrl?: string | null;
  upstream: string | null;
  providerFixture: string | null;
  posthog: string | null;
  r2Dir: string | null;
  label: string;
  reportDir: string;
  env: Env;
  argv: readonly string[];
  log: (s: string) => void;
  ask: (question: string) => Promise<boolean>;
  run: (cmd: StepCommand, args: readonly string[], env: Env, log: (s: string) => void) => Promise<RunCommandResult>;
  /** Test seam: the database client (default lib/db-target.ts openDb). */
  openDb?: (target: DbTarget) => ReturnType<typeof openDb>;
}

export class BackfillUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackfillUsageError";
  }
}

const DB_URL_NAMES = ["DATABASE_URL", "DIRECT_URL", "TEST_DATABASE_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL", "POSTGRES_PRISMA_URL"];

/** The child env: the shell's, with every database URL replaced by the target (the old one removed), plus the step's own names. */
export function childEnv(base: Env, target: DbTarget, extra: Record<string, string> = {}): Env {
  const env: Env = { ...base };
  for (const k of DB_URL_NAMES) delete env[k];
  for (const k of ["OLD_DIRECT_URL", "PROD_DIRECT_URL", "DRILL_DIRECT_URL", "TRANSIT_DIRECT_URL"]) delete env[k];
  env.DATABASE_URL = target.url;
  env.DIRECT_URL = target.url;
  // The launch tools of this folder read the target as PROD_DIRECT_URL (lib/db-target.ts).
  env.PROD_DIRECT_URL = target.url;
  return { ...env, ...extra };
}

/** Runs `pnpm exec tsx <script> …args` in apps/web or packages/db, echoing lines (URLs removed); keeps the last 15. */
export function runCommand(cmd: StepCommand, args: readonly string[], env: Env, log: (s: string) => void): Promise<RunCommandResult> {
  const cwd = path.join(REPO_ROOT, cmd.cwd === "web" ? "apps/web" : "packages/db");
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", ["exec", "tsx", cmd.script, ...args], { cwd, env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
    const tail: string[] = [];
    let buf = "";
    const onData = (d: Buffer) => {
      buf += d.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const raw of lines) {
        const line = redactUrls(raw);
        if (/DEP0205|trace-deprecation/.test(line) || line.trim() === "") continue;
        log(`    │ ${line}`);
        tail.push(line);
        if (tail.length > 15) tail.shift();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (e) => reject(e));
    child.on("close", (code) => {
      if (buf.trim()) {
        log(`    │ ${redactUrls(buf)}`);
        tail.push(redactUrls(buf));
      }
      resolve({ code: code ?? 1, tail });
    });
  });
}

/**
 * `--revalidate-url` is an origin (no path, query or credentials): https when the target is a production host, loopback
 * when the target is loopback, so a local rehearsal can never purge the cache of a live deployment.
 */
export function assertRevalidateUrl(raw: string, window: boolean): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BackfillUsageError("--revalidate-url must be an origin such as https://<deployment>");
  }
  if (u.username || u.password || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) throw new BackfillUsageError("--revalidate-url must be an origin only (no path, query or credentials)");
  const loopback = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname);
  if (window && u.protocol !== "https:") throw new LaunchGuardError("refusing: --revalidate-url must be https for a production target");
  if (!window && !loopback) throw new LaunchGuardError("refusing: --revalidate-url must be a loopback origin for a loopback target");
  return u.origin;
}

/** Pure: the steps to visit (variant order, then phase / from / only). */
export function selectSteps(variant: Pick<LaunchVariant, "backfills">, opts: Pick<BackfillAllOptions, "phase" | "from" | "only">): BackfillStep[] {
  let steps = stepsForVariant(variant);
  if (opts.phase !== "all") steps = steps.filter((s) => s.phase === opts.phase);
  if (opts.from) {
    const i = steps.findIndex((s) => s.id === opts.from);
    if (i < 0) throw new BackfillUsageError(`--from ${opts.from} is not a step of this variant and phase`);
    steps = steps.slice(i);
  }
  if (opts.only) steps = steps.filter((s) => opts.only!.has(s.id));
  return steps;
}

export async function backfillAll(opts: BackfillAllOptions): Promise<{ code: number; steps: Record<string, StepReport>; reportPath: string }> {
  const t0 = Date.now();
  const log = opts.log;
  const target = resolveTarget("new", { env: opts.env, argv: opts.argv, envName: opts.targetEnv, lists: ["BACKFILL_ALLOWED_HOSTS"] });
  const window = target.guard.kind !== "loopback";
  if (window) {
    const local = { "--yes-to": opts.yesTo.size > 0, "--upstream": !!opts.upstream, "--provider-fixture": !!opts.providerFixture, "--posthog": !!opts.posthog, "--r2-dir": !!opts.r2Dir };
    const used = Object.entries(local).filter(([, v]) => v).map(([k]) => k);
    if (used.length) throw new LaunchGuardError(`refusing: ${used.join(", ")} ${used.length > 1 ? "are" : "is"} for loopback rehearsals only (target ${target.guard.host})`);
  }
  const revalidateUrl = opts.revalidateUrl ? assertRevalidateUrl(opts.revalidateUrl, window) : null;
  const variant = await loadVariant(opts.variant ? { variant: opts.variant } : {});
  const env: Env = { ...opts.env };
  if (opts.upstream) {
    Object.assign(env, localMockEnv(opts.upstream, opts.env, SYNTHETIC_PRODUCTS));
    if (opts.providerFixture) log(`upstream mock seeded with ${await seedUpstreamMock(opts.upstream, opts.providerFixture)} subscription(s)`);
  }
  if (opts.posthog) {
    const u = new URL(opts.posthog);
    if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname)) throw new LaunchGuardError("refusing: --posthog must be a loopback sink");
    env.POSTHOG_HOST = u.origin;
    env.POSTHOG_PROJECT_KEY = env.POSTHOG_PROJECT_KEY?.trim() || "phc_local_sink";
    // the persons lookup of posthog-alias (step 19) goes to the same sink
    env.POSTHOG_API_HOST = u.origin;
    env.POSTHOG_PROJECT_ID = env.POSTHOG_PROJECT_ID?.trim() || "1";
    env.POSTHOG_PERSONAL_API_KEY = env.POSTHOG_PERSONAL_API_KEY?.trim() || "phx_local_sink";
  }
  const ctx: StepContext = { variant, target, window, env, r2Dir: opts.r2Dir ? assertOutsideRepo(opts.r2Dir) : null, lessonsReviewedBy: opts.lessonsReviewedBy, healthUrl: opts.healthUrl, revalidateUrl };
  const steps = selectSteps(variant, opts);
  log(`target   ${target.label} (${target.guard.kind}${target.guard.via ? ` via ${target.guard.via}` : ""})`);
  log(`variant  ${variant.id}; phase ${opts.phase}; ${steps.length} step(s); mode ${opts.apply ? "APPLY (each step asks apply? (yes))" : "dry run (no writes; pass --apply)"}`);
  if (opts.yesTo.size) log(`consent  scripted yes for ${[...opts.yesTo].join(", ")} (loopback rehearsal)`);

  const report: Record<string, StepReport> = {};
  for (const s of steps) report[s.id] = { status: "not-reached", order: s.order, phase: s.phase };

  if (window) {
    const blocked = steps.filter((s) => s.windowBlocked && (!s.available || s.available(ctx).ok));
    if (blocked.length && opts.apply) {
      for (const s of blocked) {
        report[s.id] = { ...report[s.id]!, status: "blocked", reason: s.windowBlocked! };
        log(`BLOCKED  ${s.order}. ${s.id}: ${s.windowBlocked}`);
      }
      return finish(1);
    }
  }

  const db = (opts.openDb ?? openDb)(target);
  let code = 0;
  try {
    for (const s of steps) {
      const r = report[s.id]!;
      const head = `${String(s.order).padStart(2)}. ${s.id.padEnd(19)} ${s.ref.padEnd(13)}`;
      const avail = s.available ? s.available(ctx) : ({ ok: true } as const);
      if (!avail.ok) {
        r.status = avail.status;
        r.reason = avail.reason;
        log(`${head} ${avail.status}: ${avail.reason}`);
        if (opts.apply && (avail.status === "needs-option" || avail.status === "missing-script")) {
          code = 1;
          break;
        }
        continue;
      }
      if (window && s.windowBlocked) log(`${head} WARNING: ${s.windowBlocked}`);
      const count = await s.count(db, ctx);
      r.count = count;
      log(`${head} ${s.title}  count ${fmt(count)}`);
      const commands = s.commands(ctx);
      if (!opts.apply) {
        r.status = "dry-run";
        if (opts.scriptDryRuns) {
          for (const c of commands) {
            const res = await opts.run(c, c.dry, childEnv(env, target, window ? c.env ?? {} : {}), log);
            if (res.code !== 0) {
              r.status = "failed";
              r.reason = `dry run of ${c.script} exited ${res.code}`;
              code = 1;
            }
          }
        }
        continue;
      }
      // Each command's dry run runs right before its own apply: a later command may read what an earlier one wrote
      // (the lesson build needs the practice positions the seed inserts). The step asks once, after the first dry run.
      const st = Date.now();
      let consented = false;
      for (const c of commands) {
        const cenv = childEnv(env, target, window ? c.env ?? {} : {});
        log(`    dry run: ${c.script} ${c.dry.join(" ")}`);
        const dry = await opts.run(c, c.dry, cenv, log);
        if (dry.code !== 0) {
          r.status = "failed";
          r.reason = `dry run of ${c.script} exited ${dry.code}`;
          break;
        }
        if (!consented) {
          consented = opts.yesTo.has("all") || opts.yesTo.has(s.id) ? (log(`    apply? (yes) yes  [--yes-to, loopback]`), true) : await opts.ask(`${s.order}. ${s.id}: apply? (yes) `);
          if (!consented) {
            r.status = "declined";
            r.reason = "the operator did not answer yes";
            break;
          }
        }
        log(`    apply:   ${c.script} ${c.apply.join(" ")}`);
        const res = await opts.run(c, c.apply, cenv, log);
        if (res.code !== 0) {
          r.status = "failed";
          r.reason = `${c.script} exited ${res.code}`;
          break;
        }
        if (c.verifyArgs) {
          const v = await opts.run(c, c.verifyArgs, cenv, log);
          if (v.code !== 0) {
            r.status = "failed";
            r.reason = `${c.script} ${c.verifyArgs.join(" ")} exited ${v.code}`;
            break;
          }
        }
      }
      if (r.status === "declined") {
        code = 1;
        log(`${head} declined: stopping (resume with --from ${s.id})`);
        break;
      }
      if (r.status !== "failed") {
        const v = await s.verify(db, ctx);
        r.verify = v.detail;
        if (!v.ok) {
          r.status = "failed";
          r.reason = `verification: ${v.reason ?? "failed"}`;
        } else if (window && s.id === "clerk-claims" && !(await opts.ask("13. clerk-claims: do 20 sampled users show md in a fresh session token? (yes) "))) {
          r.status = "failed";
          r.reason = "the owner's 20-user claims sample did not pass";
        } else r.status = "ok";
      }
      r.ms = Date.now() - st;
      log(`${head} ${r.status === "ok" ? "ok" : "FAILED"}  verify ${fmt(r.verify ?? {})}  (${fmtMs(r.ms)})${r.reason ? `  ${r.reason}` : ""}`);
      if (r.status !== "ok") {
        code = 1;
        log(`stopping at the first failure (resume with --from ${s.id} after the fix)`);
        break;
      }
    }
  } finally {
    await db.$disconnect();
  }
  return finish(code);

  function finish(c: number) {
    const reportPath = writeReport(opts.label, {
      label: opts.label,
      at: isoNow(),
      mode: opts.apply ? "apply" : "dry-run",
      variant: variant.id,
      phase: opts.phase,
      target: target.label,
      steps: Object.fromEntries(Object.entries(report).map(([k, v]) => [k, v.reason ? { ...v, reason: safeText(v.reason) } : v])),
      ok: c === 0,
      durationMs: Date.now() - t0,
    }, opts.reportDir);
    const by = (st: StepStatus) => Object.values(report).filter((x) => x.status === st).length;
    log(
      `${c === 0 ? "DONE" : "STOPPED"}  ok ${by("ok")}, dry-run ${by("dry-run")}, skipped ${by("not-in-variant") + by("outside-party") + by("skipped-by-option")}, ` +
        `needs an option ${by("needs-option")}, failed ${by("failed") + by("blocked") + by("declined") + by("missing-script")}, not reached ${by("not-reached")}  ` +
        `(${fmtMs(Date.now() - t0)}; report ${path.relative(REPO_ROOT, reportPath)})`,
    );
    return { code: c, steps: report, reportPath };
  }
}

function fmt(r: Record<string, number>): string {
  const e = Object.entries(r);
  return e.length ? e.map(([k, v]) => `${k}=${v}`).join(" ") : "—";
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const STEP_SET = new Set<string>(BACKFILL_STEP_IDS);

function stepId(v: string): BackfillStepId {
  if (!STEP_SET.has(v)) throw new BackfillUsageError(`unknown step ${v} (steps: ${BACKFILL_STEP_IDS.join(", ")})`);
  return v as BackfillStepId;
}

export function parseArgs(argv: readonly string[]): Omit<BackfillAllOptions, "log" | "ask" | "run" | "env" | "argv"> {
  const o: Omit<BackfillAllOptions, "log" | "ask" | "run" | "env" | "argv"> = {
    apply: false,
    yesTo: new Set(),
    phase: "window",
    scriptDryRuns: false,
    lessonsReviewedBy: null,
    healthUrl: null,
    revalidateUrl: null,
    upstream: null,
    providerFixture: null,
    posthog: null,
    r2Dir: null,
    label: "",
    reportDir: DEFAULT_REPORT_DIR,
  };
  const yes = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new BackfillUsageError(`${a} needs a value`);
      return v;
    };
    switch (a) {
      case "--apply":
        o.apply = true;
        break;
      case "--dry-run":
        o.apply = false;
        break;
      case "--i-am-in-the-window":
        break;
      case "--yes-to":
        for (const x of val().split(",")) yes.add(x === "all" ? "all" : stepId(x));
        break;
      case "--phase": {
        const p = val();
        if (p !== "window" && p !== "after-open" && p !== "all") throw new BackfillUsageError("--phase must be window, after-open or all");
        o.phase = p;
        break;
      }
      case "--from":
        o.from = stepId(val());
        break;
      case "--only":
        o.only = new Set(val().split(",").map(stepId));
        break;
      case "--target-env":
        o.targetEnv = val();
        break;
      case "--variant": {
        const v = val();
        if (!(VARIANT_IDS as readonly string[]).includes(v)) throw new BackfillUsageError(`--variant must be one of ${VARIANT_IDS.join(", ")}`);
        o.variant = v as VariantId;
        break;
      }
      case "--script-dry-runs":
        o.scriptDryRuns = true;
        break;
      case "--lessons-reviewed-by":
        o.lessonsReviewedBy = val();
        break;
      case "--health-url":
        o.healthUrl = val();
        break;
      case "--revalidate-url":
        o.revalidateUrl = val();
        break;
      case "--upstream":
        o.upstream = val();
        break;
      case "--provider-fixture":
        o.providerFixture = path.resolve(val());
        break;
      case "--posthog":
        o.posthog = val();
        break;
      case "--r2-dir":
        o.r2Dir = path.resolve(val());
        break;
      case "--label":
        o.label = val();
        break;
      case "--report-dir":
        o.reportDir = path.resolve(val());
        break;
      default:
        throw new BackfillUsageError(`unknown argument ${a}`);
    }
  }
  o.yesTo = yes;
  if (!o.label) o.label = `backfill-${o.apply ? "apply" : "dry-run"}-${isoNow().replace(/[:]/g, "").replace(/Z$/, "z").toLowerCase()}`;
  return o;
}

async function main(argv: readonly string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (e) {
    console.error(`backfill-all: ${(e as Error).message}`);
    return 2;
  }
  const { code } = await backfillAll({ ...parsed, env: process.env, argv, log: (s) => console.log(s), ask: (q) => askYes(q), run: runCommand });
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`backfill-all failed: ${redactUrls(err instanceof Error ? `${err.name}: ${err.message}` : String(err))}`);
      process.exit(err instanceof LaunchGuardError || err instanceof BackfillUsageError ? 2 : 1);
    },
  );
}
