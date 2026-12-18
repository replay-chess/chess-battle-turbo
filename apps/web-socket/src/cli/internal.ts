// The ops signing CLI (phase-02 plan 7.5, 7.11), run INSIDE the socket container so no key ever reaches a CI log:
//
//   docker compose exec -T websocket node dist/cli/internal.js broadcast --in 30
//   docker compose exec -T websocket node dist/cli/internal.js drain [--force]
//   docker compose exec -T websocket node dist/cli/internal.js arenas     (P12: exit 3 while an arena is live)
//   docker compose exec -T websocket node dist/cli/internal.js metrics
//   docker compose exec -T websocket node dist/cli/internal.js emit-echo --user <ref> [--text hi]   (dev/test only)
//   docker compose exec -T websocket node dist/cli/internal.js notice --stdin < notice.json            (P11 maintenance)
//   docker compose exec -T websocket node dist/cli/internal.js notice --clear
//
// `notice` sends `{ v: 1, type: "notice", notice }` to /internal/broadcast: the SystemNoticeV1 JSON from stdin (`--stdin`,
// what the ops-broadcast workflow and scripts/system/notice.ts pipe in, so no notice text ever lands in a command line)
// or from `--json '<json>'`; `--clear` (or the JSON `null`) clears it. The body is validated here before it is signed.
//
// P12 (phase-12 plan §7.5 WS-5, §14.3): `drain` answers 409 while a tournament is live unless `--force`; `arenas` reads
// /internal/metrics and exits 3 when `tournaments.active > 0` (the deploy workflow waits on it), 0 otherwise.
//
// It signs with the `ops` key of INTERNAL_API_SECRET (the container's env; `--kid web` for emit-echo) through
// @repo/contracts/internal/auth and calls http://127.0.0.1:$PORT. Prints the status and the JSON answer (never a
// key); exits 1 on anything but 2xx.
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { NoticeBroadcastBody } from "@repo/contracts/socket/internal";

const USAGE = `usage: internal.js <broadcast --in <5..600> | notice (--stdin | --json <json> | --clear) | drain [--force] | metrics | arenas | emit-echo --user <ref> [--text <t>]> [--url <base>] [--kid <kid>]`;

/** `arenas`: exit code when an arena is live (the deploy waits and retries; `force` skips the wait). */
export const EXIT_ARENA_LIVE = 3;

/** Live arenas in a /internal/metrics answer (0 when the block is absent: TOURNAMENT_ENGINE off, an older image). */
export function liveArenasOf(text: string): number {
  try {
    const body = JSON.parse(text) as { tournaments?: { active?: unknown } } | null;
    const n = body?.tournaments?.active;
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

/** The notice body for `notice`, or an error naming what is wrong (never echoing the input). */
export function noticeBody(args: string[], stdin: string | undefined): string | { error: string } {
  let raw: string | undefined;
  if (args.includes("--clear")) raw = "null";
  else if (args.includes("--stdin")) raw = stdin;
  else raw = arg(args, "json");
  if (raw === undefined || !raw.trim()) return { error: "notice needs --stdin (with JSON on stdin), --json <json> or --clear" };
  let notice: unknown;
  try {
    notice = JSON.parse(raw);
  } catch {
    return { error: "the notice is not valid JSON" };
  }
  const parsed = NoticeBroadcastBody.safeParse({ v: 1, type: "notice", notice });
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.slice(1).join(".") || "notice"))].join(", ");
    return { error: `the notice is not a valid SystemNoticeV1 (${fields})` };
  }
  return JSON.stringify(parsed.data);
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

export interface CliRequest {
  method: "GET" | "POST";
  path: string;
  body: string;
  kid: string;
}

export function requestFor(args: string[], stdin?: string): CliRequest | { error: string } {
  const [command] = args;
  const kid = arg(args, "kid");
  switch (command) {
    case "broadcast": {
      const inSeconds = Number(arg(args, "in") ?? "30");
      if (!Number.isInteger(inSeconds) || inSeconds < 5 || inSeconds > 600) return { error: "--in must be 5..600" };
      return { method: "POST", path: "/internal/broadcast", body: JSON.stringify({ v: 1, type: "restart", inSeconds }), kid: kid ?? "ops" };
    }
    case "notice": {
      const body = noticeBody(args, stdin);
      if (typeof body !== "string") return body;
      return { method: "POST", path: "/internal/broadcast", body, kid: kid ?? "ops" };
    }
    case "drain":
      return {
        method: "POST",
        path: "/internal/drain",
        body: JSON.stringify(args.includes("--force") ? { v: 1, force: true } : { v: 1 }),
        kid: kid ?? "ops",
      };
    case "metrics":
    case "arenas":
      return { method: "GET", path: "/internal/metrics", body: "", kid: kid ?? "ops" };
    case "emit-echo": {
      const userRef = arg(args, "user");
      if (!userRef) return { error: "--user <ref> is required" };
      const body = { v: 1, targets: [{ userRef }], event: "test:echo", data: { text: arg(args, "text") ?? "echo", at: Date.now() } };
      return { method: "POST", path: "/internal/emit", body: JSON.stringify(body), kid: kid ?? "web" };
    }
    default:
      return { error: USAGE };
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

async function main(argv: string[]): Promise<number> {
  const stdin = argv[0] === "notice" && argv.includes("--stdin") ? await readStdin() : undefined;
  const req = requestFor(argv, stdin);
  if ("error" in req) {
    console.error(req.error);
    return 2;
  }
  let keys;
  try {
    keys = parseKeyRing(process.env.INTERNAL_API_SECRET);
  } catch (error) {
    console.error(`INTERNAL_API_SECRET: ${error instanceof Error ? error.message : "invalid"}`);
    return 2;
  }
  if (!keys.keys.has(req.kid)) {
    console.error(`INTERNAL_API_SECRET has no "${req.kid}" key`);
    return 2;
  }
  const base = (arg(argv, "url") ?? `http://127.0.0.1:${process.env.PORT ?? "3002"}`).replace(/\/+$/, "");
  const headers = signInternal({ keys, method: req.method, path: req.path, body: req.body, nowMs: Date.now(), kid: req.kid });
  const res = await fetch(`${base}${req.path}`, {
    method: req.method,
    headers: { ...headers, ...(req.body ? { "content-type": "application/json" } : {}) },
    ...(req.method === "POST" ? { body: req.body } : {}),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  if (argv[0] === "arenas") {
    if (!res.ok) {
      console.log(`${res.status} ${text}`);
      return 1;
    }
    const live = liveArenasOf(text);
    console.log(`live arenas: ${live}`);
    return live > 0 ? EXIT_ARENA_LIVE : 0;
  }
  console.log(`${res.status} ${text}`);
  return res.ok ? 0 : 1;
}

const isEntry = (() => {
  const entry = process.argv[1] ?? "";
  return /cli[\\/]internal\.(js|ts|mjs)$/.test(entry);
})();
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(`request failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
