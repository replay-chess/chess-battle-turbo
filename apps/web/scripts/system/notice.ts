/**
 * The maintenance notice, from the owner's laptop (phase-11 plan §5.3 "Maintenance", §7.5 "Ops path", D10; WP-F).
 * Runbook: docs/runbooks/maintenance.md.
 *
 *   cd apps/web
 *   pnpm notice:set --target dev --mode scheduled --starts 2026-11-20T14:00:00Z --minutes 30 \
 *     --message "We’re moving games to faster servers." [--affects all] [--id 2026-11-20-db-move] [--status-url <url>]
 *   pnpm notice:set --target dev --mode active --minutes 30 --message "…"          (starts now)
 *   pnpm notice:clear --target dev            (mode `resolved`: open tabs show "We’re back" for 10 minutes)
 *   pnpm notice:clear --target dev --remove   (deletes the notice at once)
 *   pnpm notice:restart --target dev --in 30  (P2's restart notice to every live game, without a deploy)
 *
 * Every command takes `--via gh` (default: `gh workflow run ops-broadcast.yml`, which runs the socket's signing CLI
 * inside the container) or `--via ssh` (the same CLI over `ssh -i ~/.ssh/oci_deploy deploy@$OCI_DEV_HOST|$OCI_HOST`,
 * for an emergency without GitHub), `--skip-edge` (broadcast only: a deployment on the env fallback), `--skip-broadcast`
 * (Edge Config only) and `--dry-run` (validates and prints the plan; no network, no process).
 *
 * Steps of `set` / `clear`:
 *   1. the notice is built and validated with SystemNoticeV1 (the same schema getOps() parses);
 *   2. Edge Config store `replay-ops`, key `notice`, through the Vercel API (PATCH /v1/edge-config/<id>/items;
 *      VERCEL_API_TOKEN, EDGE_CONFIG_ID, optional VERCEL_TEAM_ID): 1 of the 100 writes a month (Hobby). The web reads it
 *      within its memo (≤ 300 s idle, 120 s scheduled, 60 s active);
 *   3. the socket broadcast `{ v: 1, type: "notice", notice }`: open tabs get `system:notice` at once, and the socket
 *      starts (or stops) refusing new pairings during an `online` / `all` window.
 * Nothing secret is printed: the token never leaves the Authorization header, hosts come from the environment.
 * Stage A (local build): only `--dry-run` was run; the store and the servers are stage B (owner).
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { NOTICE_AREAS, SystemNoticeV1, type NoticeArea } from "@repo/contracts/http/system";

export type Target = "dev" | "production";
export type Via = "gh" | "ssh";
export type Command = "set" | "clear" | "restart";

export type Options = {
  command: Command;
  target: Target;
  via: Via;
  dryRun: boolean;
  skipEdge: boolean;
  skipBroadcast: boolean;
  // set
  mode?: "scheduled" | "active";
  startsAt?: string;
  minutes?: number;
  endsAt?: string;
  message?: string;
  affects?: NoticeArea[];
  id?: string;
  statusUrl?: string;
  // clear
  remove: boolean;
  // restart
  inSeconds?: number;
};

const USAGE = `usage: notice.ts <set|clear|restart> --target dev|production [--via gh|ssh] [--dry-run] [--skip-edge] [--skip-broadcast]
  set:     --mode scheduled|active --message <text> (--minutes <n> | --ends <iso>) [--starts <iso>] [--affects all,online,coach,import] [--id <id>] [--status-url <url>]
  clear:   [--remove]
  restart: --in <5..600>`;

function flag(args: string[], name: string): boolean {
  return args.includes(`--${name}`);
}

function value(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  return v === undefined || v.startsWith("--") ? undefined : v;
}

/** The command line as Options, or an error message. */
export function parseArgs(argv: string[]): Options | { error: string } {
  const [command, ...args] = argv;
  if (command !== "set" && command !== "clear" && command !== "restart") return { error: USAGE };
  const target = value(args, "target");
  if (target !== "dev" && target !== "production") return { error: "--target dev|production is required" };
  const via = value(args, "via") ?? "gh";
  if (via !== "gh" && via !== "ssh") return { error: "--via must be gh or ssh" };
  const base: Options = {
    command,
    target,
    via,
    dryRun: flag(args, "dry-run"),
    skipEdge: flag(args, "skip-edge"),
    skipBroadcast: flag(args, "skip-broadcast"),
    remove: flag(args, "remove"),
  };
  if (command === "restart") {
    const n = Number(value(args, "in") ?? "30");
    if (!Number.isInteger(n) || n < 5 || n > 600) return { error: "--in must be 5..600" };
    return { ...base, inSeconds: n };
  }
  if (command === "clear") return base;

  const mode = value(args, "mode");
  if (mode !== "scheduled" && mode !== "active") return { error: "--mode scheduled|active is required" };
  const message = value(args, "message");
  if (!message) return { error: "--message is required" };
  const minutesRaw = value(args, "minutes");
  const minutes = minutesRaw === undefined ? undefined : Number(minutesRaw);
  if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 1 || minutes > 24 * 60)) return { error: "--minutes must be 1..1440" };
  const endsAt = value(args, "ends");
  if (minutes === undefined && !endsAt) return { error: "--minutes or --ends is required" };
  const startsAt = value(args, "starts");
  if (mode === "scheduled" && !startsAt) return { error: "a scheduled notice needs --starts <iso>" };
  const affectsRaw = (value(args, "affects") ?? "all").split(",").map((a) => a.trim().toLowerCase());
  if (!affectsRaw.every((a) => (NOTICE_AREAS as readonly string[]).includes(a))) return { error: `--affects takes ${NOTICE_AREAS.join(", ")}` };
  return {
    ...base,
    mode,
    message,
    minutes,
    endsAt,
    startsAt,
    affects: [...new Set(affectsRaw)] as NoticeArea[],
    id: value(args, "id"),
    statusUrl: value(args, "status-url"),
  };
}

/** The notice `set` writes, validated, or the list of fields that are wrong. */
export function buildNotice(o: Options, nowMs: number): SystemNoticeV1 | { error: string } {
  const startsMs = o.startsAt ? Date.parse(o.startsAt) : nowMs;
  if (!Number.isFinite(startsMs)) return { error: "--starts is not an ISO time" };
  const endsMs = o.endsAt ? Date.parse(o.endsAt) : startsMs + (o.minutes ?? 0) * 60_000;
  if (!Number.isFinite(endsMs)) return { error: "--ends is not an ISO time" };
  const day = new Date(startsMs).toISOString().slice(0, 10);
  const candidate = {
    v: 1,
    id: o.id ?? `${day}-maintenance`,
    mode: o.mode,
    startsAt: new Date(startsMs).toISOString(),
    endsAt: new Date(endsMs).toISOString(),
    message: o.message,
    affects: o.affects ?? ["all"],
    ...(o.statusUrl ? { statusUrl: o.statusUrl } : {}),
  };
  const parsed = SystemNoticeV1.safeParse(candidate);
  if (!parsed.success) return { error: `invalid notice: ${[...new Set(parsed.error.issues.map((i) => i.path.join(".") || "notice"))].join(", ")}` };
  return parsed.data;
}

/** `clear`: the current notice marked resolved, ending now (or at its start, if that is later). */
export function resolvedNotice(current: SystemNoticeV1, nowMs: number): SystemNoticeV1 {
  const endsMs = Math.max(Date.parse(current.startsAt), Math.min(Date.parse(current.endsAt), nowMs));
  return { ...current, mode: "resolved", endsAt: new Date(endsMs).toISOString() };
}

const VERCEL_API = "https://api.vercel.com";

/** The Vercel API request that writes (or deletes) the notice item. */
export function edgeConfigWrite(edgeConfigId: string, teamId: string | undefined, notice: SystemNoticeV1 | null): { url: string; body: string } {
  const qs = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
  const item = notice === null ? { operation: "delete", key: "notice" } : { operation: "upsert", key: "notice", value: notice };
  return { url: `${VERCEL_API}/v1/edge-config/${encodeURIComponent(edgeConfigId)}/items${qs}`, body: JSON.stringify({ items: [item] }) };
}

/** The broadcast as the socket CLI's arguments plus its stdin (the notice JSON, never in a command line). */
export type Broadcast = { cliArgs: string[]; stdin: string | null; kind: "notice" | "restart" };

export function broadcastFor(o: Options, notice: SystemNoticeV1 | null): Broadcast {
  if (o.command === "restart") return { cliArgs: ["broadcast", "--in", String(o.inSeconds ?? 30)], stdin: null, kind: "restart" };
  return { cliArgs: ["notice", "--stdin"], stdin: JSON.stringify(notice), kind: "notice" };
}

/** `gh workflow run ops-broadcast.yml …` (the workflow runs the CLI inside the container; inputs, no secrets). */
export function ghCommand(o: Options, b: Broadcast): string[] {
  const args = ["workflow", "run", "ops-broadcast.yml", "-f", `target=${o.target}`, "-f", `kind=${b.kind}`];
  if (b.kind === "restart") args.push("-f", `in_seconds=${o.inSeconds ?? 30}`);
  else args.push("-f", `notice=${b.stdin ?? "null"}`);
  return args;
}

/** `ssh … 'cd /opt/replay-chess && docker compose exec -T websocket node dist/cli/internal.js …'` (stdin = the notice). */
export function sshCommand(host: string, b: Broadcast, keyPath = join(homedir(), ".ssh", "oci_deploy")): string[] {
  const remote = `cd /opt/replay-chess && docker compose exec -T websocket node dist/cli/internal.js ${b.cliArgs.join(" ")}`;
  return ["-i", keyPath, "-o", "BatchMode=yes", `deploy@${host}`, remote];
}

function run(cmd: string, args: string[], stdin: string | null): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: [stdin === null ? "ignore" : "pipe", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
    if (stdin !== null) child.stdin?.end(stdin);
  });
}

async function vercel(method: "GET" | "PATCH", url: string, token: string, body?: string): Promise<Response> {
  return fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body } : {}),
    signal: AbortSignal.timeout(15_000),
  });
}

async function main(argv: string[]): Promise<number> {
  const o = parseArgs(argv);
  if ("error" in o) {
    console.error(o.error);
    return 2;
  }
  const now = Date.now();
  const token = process.env.VERCEL_API_TOKEN ?? "";
  const configId = process.env.EDGE_CONFIG_ID ?? "";
  const teamId = process.env.VERCEL_TEAM_ID || undefined;
  const needsEdge = o.command !== "restart" && !o.skipEdge;
  if (needsEdge && !o.dryRun && (!token || !configId)) {
    console.error("VERCEL_API_TOKEN and EDGE_CONFIG_ID are required (or pass --skip-edge for a deployment on the env fallback)");
    return 2;
  }

  // 1. The notice.
  let notice: SystemNoticeV1 | null = null;
  if (o.command === "set") {
    const built = buildNotice(o, now);
    if ("error" in built) {
      console.error(built.error);
      return 2;
    }
    notice = built;
  } else if (o.command === "clear" && !o.remove) {
    if (!needsEdge) {
      console.error("clear without Edge Config needs --remove");
      return 2;
    }
    if (o.dryRun) {
      console.log("dry run: GET the current notice from Edge Config, then PATCH it back with mode `resolved` and endsAt = now");
      console.log(`dry run: then broadcast the resolved notice via ${o.via}`);
      return 0;
    }
    const { url } = edgeConfigWrite(configId, teamId, null);
    const res = await vercel("GET", url.replace(/\/items(\?|$)/, "/item/notice$1"), token);
    if (res.status === 404) {
      console.log("no notice in Edge Config; nothing to clear");
      return 0;
    }
    if (!res.ok) {
      console.error(`Edge Config read failed: ${res.status}`);
      return 1;
    }
    const current = SystemNoticeV1.safeParse(await res.json());
    if (!current.success) {
      console.error("the stored notice is not a valid SystemNoticeV1; use --remove");
      return 1;
    }
    notice = resolvedNotice(current.data, now);
  }

  // 2. Edge Config.
  if (needsEdge) {
    const write = edgeConfigWrite(configId || "<EDGE_CONFIG_ID>", teamId, notice);
    if (o.dryRun) {
      const shown = write.url.replace(configId ? encodeURIComponent(configId) : encodeURIComponent("<EDGE_CONFIG_ID>"), "<EDGE_CONFIG_ID>");
      console.log(`dry run: PATCH ${shown} ${write.body}`);
    }
    else {
      const res = await vercel("PATCH", write.url, token, write.body);
      if (!res.ok) {
        console.error(`Edge Config write failed: ${res.status}`);
        return 1;
      }
      console.log(`Edge Config: notice ${notice ? `${notice.mode} (${notice.id})` : "deleted"}`);
    }
  }

  // 3. The socket broadcast.
  if (o.skipBroadcast) return 0;
  const b = broadcastFor(o, notice);
  if (o.via === "gh") {
    const args = ghCommand(o, b);
    if (o.dryRun) {
      console.log(`dry run: gh ${args.join(" ")}`);
      return 0;
    }
    return run("gh", args, null);
  }
  const hostVar = o.target === "production" ? "OCI_HOST" : "OCI_DEV_HOST";
  const host = process.env[hostVar];
  if (!host && !o.dryRun) {
    console.error(`${hostVar} is required for --via ssh`);
    return 2;
  }
  const args = sshCommand(host ?? `<${hostVar}>`, b);
  if (o.dryRun) {
    console.log(`dry run: ssh ${args.slice(0, -2).join(" ")} deploy@<${hostVar}> '${args.at(-1)}'${b.stdin ? " < notice.json" : ""}`);
    return 0;
  }
  return run("ssh", args, b.stdin);
}

const isEntry = /scripts[\\/]system[\\/]notice\.(ts|js|mjs)$/.test(process.argv[1] ?? "");
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(`notice failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
