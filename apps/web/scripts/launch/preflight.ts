/**
 * Launch preflight (phase-13 plan §8.1, §8.12 G0; P13-D3). Runs the 27 checks P0-P26 and prints ONE table. It never
 * fixes anything: every red row names what to do. P0 (domain) and P16 (Vercel plan) are hard blockers.
 *
 *   cd apps/web
 *   pnpm exec tsx scripts/launch/preflight.ts                        # every check; local parts only (no network)
 *   pnpm exec tsx scripts/launch/preflight.ts --stage t-21d          # P0, P16-P20 (plan: the T-21 d run)
 *   LAUNCH_LIVE_READS=1 LAUNCH_ALLOWED_HOSTS=<hosts> pnpm exec tsx scripts/launch/preflight.ts --vercel-names <f> …
 *   pnpm exec tsx scripts/launch/preflight.ts --list-ticks           # the owner ticks and what each confirms
 *   pnpm exec tsx scripts/launch/preflight.ts --health [--socket-origin <url>]  # AD-2 health line
 *
 * Options:
 *   --stage t-21d|t-7d|t-1d|t-15m   the plan's subsets (t-21d = P0, P16-P20; the others = all)
 *   --only P0,P16                   just these checks
 *   --launch-date YYYY-MM-DD        P0's "expiry ≥ launch + 365 d" (default today)
 *   --vercel-names <file>           names-only export of the Vercel production env (P1, P6, P8, P26)
 *   --preview-names <file>          names-only export of the `launch` Preview env (P1)
 *   --socket-env <file>             names of the rendered OCI socket env file (`cut -d= -f1`, P1)
 *   --worker-env <file>             names of the rendered OCI worker env file (P1)
 *   --enum-since <rev>              the previous production release (P22; labels from PR_LABELS)
 *   --media-sample <key>            a media key to HEAD (P7; repeatable; default: the puzzle manifest + 4 shards)
 *   --ticks <file>                  owner ticks (default launch/preflight-ticks.local.json, gitignored)
 *   --fake-base <loopback URL>      tests/harness: every live HTTP read goes to this LOCAL fake as /<host><path>
 *   --json                          the results as JSON instead of the table
 *   --socket-origin <url>           --health only: the Caddy site to read (default https://ws-next.playchess.tech;
 *                                   after the window https://ws-chess.playchess.tech)
 *   --i-am-in-the-window            the launch guard's consent for a Neon database host (owner, stage B)
 *   --rehearsal                     P6 checks the payment provider's sandbox and the rehearsal lane's webhook endpoint
 *                                   (default: production, the launch path)
 *   --ack-retired-billing=<n>       P6: the owner acknowledges exactly <n> entitled members of the old database still on
 *                                   a retired billing provider (security review H1; a different count fails again)
 *
 * Live parts run only with LAUNCH_LIVE_READS=1, and only against hosts listed in LAUNCH_ALLOWED_HOSTS (databases:
 * PROD_DIRECT_URL / OLD_DIRECT_URL through the launch guard, read-only sessions). Without them every live part is
 * `needs-owner` and nothing outside this machine is contacted. Tokens are read from the env into request headers only;
 * nothing secret is printed.
 *
 * Exit: 0 every selected check passes; 1 any check fails or needs the owner (G0 needs all 27 green); 2 usage.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describeLaunchHealth, readLaunchHealth, readyUrlsFor } from "../../lib/launch/p12/admin-health";
import { LaunchGuardError } from "./lib/guard";
import { createContext, livePart, type ContextOptions, type PreflightContext } from "./lib/preflight/context";
import { PREFLIGHT_CHECKS, PREFLIGHT_STAGES } from "./lib/preflight/index";
import { PRELAUNCH_SOCKET_ORIGIN, psqlQueueReader } from "./lib/preflight/p10-oci";
import { ACK_RETIRED_BILLING_FLAG } from "./lib/preflight/retired-billing";
import { type CheckResult, type CheckStatus, type PreflightCheck } from "./lib/preflight/types";

export interface PreflightRow {
  id: string;
  title: string;
  kind: PreflightCheck["kind"];
  hardBlocker: boolean;
  status: CheckStatus;
  detail: string;
  parts: CheckResult["parts"];
  ms: number;
}

export interface PreflightReport {
  rows: PreflightRow[];
  green: boolean;
  hardBlockersRed: string[];
  live: boolean;
}

interface Args {
  only: string[] | null;
  json: boolean;
  listTicks: boolean;
  health: boolean;
  socketOrigin: string;
  context: ContextOptions;
}

class UsageError extends Error {}

export function parseArgs(argv: readonly string[]): Args {
  const inputs: NonNullable<ContextOptions["inputs"]> = {};
  const a: Args = { only: null, json: false, listTicks: false, health: false, socketOrigin: PRELAUNCH_SOCKET_ORIGIN, context: { inputs } };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${k} needs a value`);
      return v;
    };
    switch (k) {
      case "--stage": {
        const s = value();
        const sel = PREFLIGHT_STAGES[s];
        if (!sel) throw new UsageError(`--stage takes ${Object.keys(PREFLIGHT_STAGES).join(", ")}`);
        a.only = sel === "all" ? null : [...sel];
        break;
      }
      case "--only":
        a.only = value()
          .split(",")
          .map((x) => x.trim().toUpperCase())
          .filter(Boolean);
        for (const id of a.only) if (!PREFLIGHT_CHECKS.some((c) => c.id === id)) throw new UsageError(`--only: unknown check ${id}`);
        break;
      case "--launch-date": {
        const v = value();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(`${v}T00:00:00Z`).getTime())) throw new UsageError("--launch-date takes YYYY-MM-DD");
        inputs.launchDate = new Date(`${v}T00:00:00Z`);
        break;
      }
      case "--vercel-names":
        inputs.vercelNames = value();
        break;
      case "--preview-names":
        inputs.previewNames = value();
        break;
      case "--socket-env":
        inputs.socketEnv = value();
        break;
      case "--worker-env":
        inputs.workerEnv = value();
        break;
      case "--enum-since":
        inputs.enumSince = value();
        break;
      case "--media-sample":
        (inputs.mediaSamples ??= []).push(value());
        break;
      case "--ticks":
        a.context.ticksFile = value();
        break;
      case "--fake-base":
        a.context.fakeBase = value();
        break;
      case "--json":
        a.json = true;
        break;
      case "--list-ticks":
        a.listTicks = true;
        break;
      case "--health":
        a.health = true;
        break;
      case "--socket-origin": {
        const v = value();
        if (!/^https:\/\/[\w.-]+(:\d+)?\/?$/.test(v)) throw new UsageError("--socket-origin takes an https origin");
        a.socketOrigin = v;
        break;
      }
      case "--i-am-in-the-window":
      case "--rehearsal":
        break;
      default:
        // P6's acknowledgement of entitled members left on a retired billing provider: the exact count (H1).
        if (k.startsWith(`${ACK_RETIRED_BILLING_FLAG}=`)) {
          if (!/^\d{1,9}$/.test(k.slice(ACK_RETIRED_BILLING_FLAG.length + 1))) throw new UsageError(`${ACK_RETIRED_BILLING_FLAG}=<n> takes the exact count`);
          break;
        }
        if (k === ACK_RETIRED_BILLING_FLAG) throw new UsageError(`${ACK_RETIRED_BILLING_FLAG}=<n> takes the exact count`);
        throw new UsageError(`unknown argument ${k}`);
    }
  }
  return a;
}

/** Runs the selected checks in order (sequentially: several share psql and the network budget). */
export async function runPreflight(ctx: PreflightContext, only: readonly string[] | null = null): Promise<PreflightReport> {
  const rows: PreflightRow[] = [];
  for (const c of PREFLIGHT_CHECKS) {
    if (only && !only.includes(c.id)) continue;
    const started = performance.now();
    let r: CheckResult;
    try {
      r = await c.run(ctx);
    } catch (err) {
      // A crash of a check is a red row with the reason, never a silent pass.
      const msg = err instanceof Error ? err.message : String(err);
      r = { status: "fail", detail: `check crashed: ${msg.replace(/postgres(ql)?:\/\/\S+/gi, "<db-url>").slice(0, 300)}`, parts: [] };
    }
    rows.push({ id: c.id, title: c.title, kind: c.kind, hardBlocker: Boolean(c.hardBlocker), status: r.status, detail: r.detail, parts: r.parts, ms: Math.round(performance.now() - started) });
  }
  const hardBlockersRed = rows.filter((r) => r.hardBlocker && r.status !== "pass").map((r) => r.id);
  return { rows, green: rows.every((r) => r.status === "pass"), hardBlockersRed, live: ctx.live };
}

const MARK: Record<CheckStatus, string> = { pass: "PASS", fail: "FAIL", "needs-owner": "OWNER" };

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out.length ? out : [""];
}

/** The one table preflight prints (fixed columns; the detail wraps under its own column). */
export function renderReport(r: PreflightReport): string {
  const lines: string[] = [];
  lines.push(`Launch preflight (plan §8.1) · ${r.rows.length} check(s) · live reads ${r.live ? "ON" : "off (local parts only)"}`);
  const head = `${"#".padEnd(4)} ${"status".padEnd(6)} ${"kind".padEnd(5)} ${"check".padEnd(44)} detail`;
  lines.push(head, "-".repeat(Math.max(head.length, 140)));
  for (const row of r.rows) {
    const title = `${row.title.slice(0, 41)}${row.title.length > 41 ? "…" : ""}${row.hardBlocker ? " ⛔" : ""}`;
    const detail = wrap(row.detail, 78);
    lines.push(`${row.id.padEnd(4)} ${MARK[row.status].padEnd(6)} ${row.kind.padEnd(5)} ${title.padEnd(44)} ${detail[0]}`);
    for (const d of detail.slice(1)) lines.push(`${"".padEnd(4 + 1 + 6 + 1 + 5 + 1 + 44)} ${d}`);
  }
  const count = (s: CheckStatus) => r.rows.filter((x) => x.status === s).length;
  lines.push("-".repeat(140));
  lines.push(`${count("pass")} pass · ${count("fail")} fail · ${count("needs-owner")} need the owner${r.hardBlockersRed.length ? ` · HARD BLOCKER red: ${r.hardBlockersRed.join(", ")} (⛔)` : ""}`);
  lines.push(r.green ? "preflight: GREEN" : "preflight: NOT GREEN (G0 needs all 27 checks green)");
  return lines.join("\n");
}

async function health(ctx: PreflightContext, socketOrigin: string, log: (s: string) => void): Promise<number> {
  const [part] = await livePart("health", async () => {
    const h = await readLaunchHealth({
      ...readyUrlsFor(socketOrigin),
      readQueue: psqlQueueReader(ctx),
      fetch: async (url, init) => {
        const r = await ctx.http(url, { headers: (init.headers as Record<string, string>) ?? {}, label: "ready" });
        return new Response(r.text || null, { status: r.status, headers: r.headers });
      },
    });
    return { name: "health", status: h.ok ? "pass" : "fail", detail: describeLaunchHealth(h) };
  });
  log(`health: ${part!.status} · ${part!.detail}`);
  return part!.status === "pass" ? 0 : 1;
}

export async function main(argv: readonly string[], log: (s: string) => void = (s) => console.log(s), ctxOverrides: ContextOptions = {}): Promise<number> {
  let a: Args;
  let ctx: PreflightContext;
  try {
    a = parseArgs(argv);
    ctx = createContext({ ...a.context, ...ctxOverrides, inputs: { ...a.context.inputs, ...ctxOverrides.inputs }, argv });
  } catch (err) {
    if (err instanceof UsageError || err instanceof LaunchGuardError) {
      log(`preflight: ${err.message}`);
      return 2;
    }
    throw err;
  }
  if (a.listTicks) {
    log(`Owner ticks (${ctx.ticks.file}; each { "by": "<who>", "at": "YYYY-MM-DD", "note": "…" } under "ticks"):`);
    for (const c of PREFLIGHT_CHECKS) for (const t of c.ticks ?? []) log(`  ${t.id.padEnd(30)} ${t.what}`);
    return 0;
  }
  if (a.health) return health(ctx, a.socketOrigin, log);
  const report = await runPreflight(ctx, a.only);
  log(a.json ? JSON.stringify(report, null, 2) : renderReport(report));
  return report.green ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`preflight: ${err instanceof Error ? err.message : String(err)}`.replace(/postgres(ql)?:\/\/\S+/gi, "<db-url>"));
      process.exit(2);
    },
  );
}
