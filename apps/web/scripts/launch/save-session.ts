/**
 * Saves a signed-in browser session for the rehearsal and smoke specs (phase-13 plan §12.3 rehearsal-member /
 * rehearsal-live, §10.1 `is_synthetic`, §11.6). The sign-in is MANUAL: a real (headed) browser opens the target's
 * /sign-in, the owner signs in by hand (the smoke account or the owner's own), and the script saves Playwright's
 * storageState once GET /api/me answers 200. It never types a credential, never calls Clerk's API and never creates a
 * user; it is never run by CI or by an automated agent.
 *
 *   pnpm --filter web exec tsx scripts/launch/save-session.ts --base https://next.playchess.tech \
 *     --out ~/replay-launch/smoke-state.json [--mark-synthetic [--apply]]
 *
 * --base      the target: https://next.playchess.tech or https://www.playchess.tech, or a loopback server.
 * --out       where the storageState goes: OUTSIDE the repository (it holds session cookies), written with mode 0600.
 * --mark-synthetic
 *             tags the signed-in person `is_synthetic: true` in PostHog (a `$set` for the person whose distinct id is
 *             the account's ref, so every production dashboard excludes the smoke account). Dry run by default: prints
 *             what it would send (no key, no email). With --apply it POSTs to POSTHOG_CAPTURE_HOST (default
 *             https://us.i.posthog.com; only PostHog's ingestion hosts or loopback are accepted) with the PUBLIC project
 *             key in NEXT_PUBLIC_POSTHOG_KEY.
 *
 * Exit codes: 0 saved (and tagged), 1 failed, 2 refused or usage.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ALLOWED_TARGET_HOSTS = ["www.playchess.tech", "next.playchess.tech"] as const;
export const POSTHOG_CAPTURE_HOSTS = ["us.i.posthog.com", "eu.i.posthog.com"] as const;
export const DEFAULT_CAPTURE_HOST = "https://us.i.posthog.com";
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

const isLoopback = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";

export interface Args {
  base: URL;
  out: string;
  markSynthetic: boolean;
  apply: boolean;
  timeoutMs: number;
}

export function expandHome(p: string, home = os.homedir()): string {
  return p === "~" ? home : p.startsWith("~/") ? path.join(home, p.slice(2)) : p;
}

/** https on the two launch hosts, or http(s) on loopback; nothing else. */
export function checkBase(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new UsageError("--base must be an absolute URL");
  }
  if (isLoopback(u.hostname)) return new URL(u.origin);
  if (u.protocol !== "https:") throw new UsageError("--base must be https outside loopback");
  if (!(ALLOWED_TARGET_HOSTS as readonly string[]).includes(u.hostname)) throw new UsageError(`--base must be one of ${ALLOWED_TARGET_HOSTS.join(", ")} or loopback`);
  return new URL(u.origin);
}

/** The storage state holds session cookies: never inside the repository. */
export function checkOut(raw: string, repoRoot = REPO_ROOT): string {
  const abs = path.resolve(expandHome(raw));
  const rel = path.relative(repoRoot, abs);
  // Outside means `..` as a whole first segment: a file in the repository named `..smoke.json` is inside (verify-1 security F5).
  const outside = rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  if (!outside) throw new UsageError("--out must be outside the repository (the file holds session cookies)");
  if (!abs.endsWith(".json")) throw new UsageError("--out must be a .json file");
  return abs;
}

export function parseArgs(argv: readonly string[]): Args {
  const value = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const base = value("--base");
  const out = value("--out");
  if (!base || !out) throw new UsageError("usage: save-session.ts --base <url> --out <file.json> [--mark-synthetic [--apply]] [--timeout-min <n>]");
  const apply = argv.includes("--apply");
  const markSynthetic = argv.includes("--mark-synthetic");
  if (apply && !markSynthetic) throw new UsageError("--apply only applies to --mark-synthetic");
  const minutes = Number(value("--timeout-min") ?? 10);
  if (!(minutes > 0 && minutes <= 60)) throw new UsageError("--timeout-min must be 1..60");
  return { base: checkBase(base), out: checkOut(out), markSynthetic, apply, timeoutMs: minutes * 60_000 };
}

export function checkCaptureHost(raw: string): URL {
  const u = new URL(raw);
  if (isLoopback(u.hostname)) return new URL(u.origin);
  if (u.protocol !== "https:" || !(POSTHOG_CAPTURE_HOSTS as readonly string[]).includes(u.hostname)) {
    throw new UsageError(`POSTHOG_CAPTURE_HOST must be one of ${POSTHOG_CAPTURE_HOSTS.join(", ")} (https) or loopback`);
  }
  return new URL(u.origin);
}

/** The `$set` capture that tags the person (PostHog's documented capture body; no other property). */
export function syntheticPayload(apiKey: string, distinctId: string, now = new Date()) {
  return {
    api_key: apiKey,
    event: "$set",
    distinct_id: distinctId,
    properties: { $set: { is_synthetic: true } },
    timestamp: now.toISOString(),
  };
}

export interface MarkResult {
  sent: boolean;
  host: string;
  distinctId: string;
  status?: number;
}

/** Dry run unless `apply`; never prints the key. */
export async function markSynthetic(opts: {
  distinctId: string;
  apply: boolean;
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
}): Promise<MarkResult> {
  const log = opts.log ?? ((l) => console.log(l));
  const host = checkCaptureHost(opts.env.POSTHOG_CAPTURE_HOST || DEFAULT_CAPTURE_HOST);
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(opts.distinctId)) throw new UsageError("the account ref does not look like a ref");
  if (!opts.apply) {
    log(`dry run: would POST $set { is_synthetic: true } for distinct_id ${opts.distinctId} to ${host.origin}/capture/ (add --apply)`);
    return { sent: false, host: host.origin, distinctId: opts.distinctId };
  }
  const key = opts.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
  if (!key) throw new UsageError("NEXT_PUBLIC_POSTHOG_KEY (the project's public key) is required with --apply");
  const res = await (opts.fetchImpl ?? fetch)(`${host.origin}/capture/`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(syntheticPayload(key, opts.distinctId)),
    signal: AbortSignal.timeout(15_000),
  });
  log(`PostHog $set is_synthetic for ${opts.distinctId}: HTTP ${res.status}`);
  if (!res.ok) throw new Error(`PostHog capture answered ${res.status}`);
  return { sent: true, host: host.origin, distinctId: opts.distinctId, status: res.status };
}

/** Writes the state with mode 0600 (and its folder 0700 when created). */
export function writeState(file: string, state: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600 });
  chmodSync(file, 0o600);
}

export async function main(argv: readonly string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ headless: false });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await page.goto(new URL("/sign-in", args.base).href);
    console.log(`Sign in by hand in the browser window (${args.base.host}). Waiting up to ${Math.round(args.timeoutMs / 60_000)} min for GET /api/me = 200…`);
    const deadline = Date.now() + args.timeoutMs;
    let ref: string | null = null;
    while (Date.now() < deadline && !ref) {
      const res = await context.request.get(new URL("/api/me", args.base).href, { failOnStatusCode: false });
      if (res.status() === 200) {
        const body = (await res.json()) as { data?: { user?: { ref?: string } } };
        ref = body.data?.user?.ref ?? null;
      }
      if (!ref) await page.waitForTimeout(3_000);
    }
    if (!ref) {
      console.error("not signed in before the timeout: nothing saved");
      return 1;
    }
    writeState(args.out, await context.storageState());
    console.log(`saved the session of account ${ref} to ${args.out} (mode 0600)`);
    if (args.markSynthetic) await markSynthetic({ distinctId: ref, apply: args.apply, env });
    return 0;
  } catch (e) {
    console.error(e instanceof UsageError ? e.message : `failed: ${e instanceof Error ? e.message : String(e)}`);
    return e instanceof UsageError ? 2 : 1;
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
