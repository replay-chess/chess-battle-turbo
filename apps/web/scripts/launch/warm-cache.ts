/**
 * Cache warm-up after the switch (phase-13 plan §9.1 "ISR catalogues" and "Vercel cold starts", §9.3, §7.12; window
 * step 17). Every catalogue page is a MISS on a new deployment, so this renders the public pages once, at 2 requests a
 * second, before the first real visitors and Googlebot arrive:
 *
 *   - the paths of the target's own `/sitemap.xml` (home, pricing, how-we-grade, the catalogue indexes and the ECO letter
 *     pages, the public learn pages, the blog) and `/sitemap-legends.xml` (every legend page), plus the fixed list
 *     FIXED_PATHS in case a sitemap is short;
 *   - the dynamic shell routes once (SHELL_PATHS), so the first members land on warm function instances;
 *   - NOT the 3,641 opening pages (`/sitemap-openings.xml`): they render on demand, one indexed read each (§9.1).
 *
 *   cd apps/web
 *   pnpm exec tsx scripts/launch/warm-cache.ts --base http://127.0.0.1:5900 [--list] [--json]       # local stack
 *   LAUNCH_LIVE_READS=1 LAUNCH_ALLOWED_HOSTS=www.playchess.tech \
 *     pnpm exec tsx scripts/launch/warm-cache.ts --base https://www.playchess.tech                   # owner, window
 *
 * Guards: GET only (redirects are not followed: a redirect is already the answer that gets cached); at most 2 requests a
 * second against a non-loopback host (`--rate` may go up to 10 on loopback); the host is loopback, or LAUNCH_LIVE_READS=1
 * and listed in LAUNCH_ALLOWED_HOSTS (D1's guard, `lib/guard.ts`). `--list` prints the paths after reading the two
 * sitemaps and requests nothing else. `--clerk-dev` (loopback only) sends a non-document Accept header, as url-parity.ts
 * does, because the local stack's Clerk development instance answers cookieless documents with a handshake redirect.
 * Exit codes: 0 every page answered below 500, 1 a 5xx or a network error (each listed), 2 refused or usage.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertLiveReadsAllowed, isLoopbackHost, LaunchGuardError } from "./lib/guard";
import { DOCUMENT_ACCEPT, NON_DOCUMENT_ACCEPT, pathOfLoc, RateLimiter, REQUEST_TIMEOUT_MS, sitemapLocs, USER_AGENT, UsageError, type Io } from "./url-parity";

export const WARM_RATE = 2;
export const MAX_LOOPBACK_WARM_RATE = 10;
export const WARM_SITEMAPS = ["/sitemap.xml", "/sitemap-legends.xml"] as const;
/** §9.1: always warmed, even if a sitemap leaves one out. */
export const FIXED_PATHS = ["/", "/pricing", "/how-we-grade", "/legends", "/openings", "/openings/eco/a", "/openings/eco/b", "/openings/eco/c", "/openings/eco/d", "/openings/eco/e", "/legends/positions", "/blog"] as const;
/** The dynamic shell routes touched once (signed out: they answer with their sign-in redirect or the page). */
export const SHELL_PATHS = ["/api/health", "/sign-in", "/sign-up", "/home", "/play", "/train", "/games"] as const;

export interface WarmResult {
  path: string;
  kind: "page" | "shell";
  status: number | null;
  ms: number;
  cache: string | null;
  error?: string;
}

/** The ordered, de-duplicated list: fixed pages, sitemap pages (openings excluded), then the shell routes. */
export function warmList(sitemapPaths: readonly string[]): { path: string; kind: "page" | "shell" }[] {
  const seen = new Set<string>();
  const out: { path: string; kind: "page" | "shell" }[] = [];
  const add = (p: string, kind: "page" | "shell") => {
    if (seen.has(p)) return;
    seen.add(p);
    out.push({ path: p, kind });
  };
  for (const p of FIXED_PATHS) add(p, "page");
  for (const p of sitemapPaths) if (!/^\/openings\/(?!eco\/)[^/]+$/.test(p.split("?")[0]!)) add(p, "page");
  for (const p of SHELL_PATHS) add(p, "shell");
  return out;
}

export interface WarmDeps {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  io?: Io;
  clock?: () => number;
  wait?: (ms: number) => Promise<void>;
}

const processIo: Io = { out: (l) => process.stdout.write(`${l}\n`), err: (l) => process.stderr.write(`${l}\n`) };

function opt(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new UsageError(`${name} needs a value`);
  return v;
}

export async function main(argv: readonly string[], deps: WarmDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const io = deps.io ?? processIo;
  const f = deps.fetchImpl ?? globalThis.fetch;
  try {
    const known = new Set(["--base", "--rate", "--list", "--json", "--clerk-dev"]);
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (!known.has(a)) throw new UsageError(`unknown argument ${a} (--base <origin> [--rate n] [--list] [--json] [--clerk-dev])`);
      if (a === "--base" || a === "--rate") i++;
    }
    const raw = opt(argv, "--base");
    if (!raw) throw new UsageError("--base <origin> is required");
    assertLiveReadsAllowed(raw, { env, label: "--base" });
    const base = new URL(raw);
    if (base.pathname !== "/" || base.search || base.username || base.password) throw new UsageError("--base must be an origin (no path, query or credentials)");
    const loopback = isLoopbackHost(base.hostname);
    const rate = opt(argv, "--rate") === undefined ? WARM_RATE : Number(opt(argv, "--rate"));
    const max = loopback ? MAX_LOOPBACK_WARM_RATE : WARM_RATE;
    if (!Number.isFinite(rate) || rate <= 0 || rate > max) throw new UsageError(`--rate must be above 0 and at most ${max} requests a second for ${base.hostname}`);
    const clerkDev = argv.includes("--clerk-dev");
    if (clerkDev && !loopback) throw new UsageError("--clerk-dev is for the local harness only");
    const limiter = new RateLimiter(rate, deps.clock, deps.wait);
    const accept = clerkDev ? NON_DOCUMENT_ACCEPT : DOCUMENT_ACCEPT;
    const get = async (p: string) => {
      await limiter.take();
      return f(new URL(p, base).href, { method: "GET", redirect: "manual", headers: { "user-agent": USER_AGENT, accept }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    };

    const fromSitemaps: string[] = [];
    for (const sm of WARM_SITEMAPS) {
      const res = await get(sm);
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined);
        io.err(`warm-cache: ${sm} answered ${res.status}; continuing with the fixed list`);
        continue;
      }
      for (const loc of sitemapLocs(await res.text())) {
        const p = pathOfLoc(loc);
        if (p) fromSitemaps.push(p);
      }
    }
    const list = warmList(fromSitemaps);
    if (argv.includes("--list")) {
      for (const item of list) io.out(`${item.kind.padEnd(5)} ${item.path}`);
      io.out(`warm-cache: ${list.length} paths (${list.filter((x) => x.kind === "page").length} pages, ${list.filter((x) => x.kind === "shell").length} shell routes); nothing requested (--list)`);
      return 0;
    }
    io.out(`warm-cache: ${list.length} paths on ${base.origin} at ${rate} req/s`);
    const results: WarmResult[] = [];
    for (const item of list) {
      const t0 = Date.now();
      try {
        const res = await get(item.path);
        await res.body?.cancel().catch(() => undefined);
        results.push({ ...item, status: res.status, ms: Date.now() - t0, cache: res.headers.get("x-vercel-cache") ?? res.headers.get("x-nextjs-cache") });
      } catch (err) {
        results.push({ ...item, status: null, ms: Date.now() - t0, cache: null, error: err instanceof Error ? err.message : String(err) });
      }
    }
    const failed = results.filter((r) => r.status === null || r.status >= 500);
    if (argv.includes("--json")) io.out(JSON.stringify({ base: base.origin, rate, results }, null, 2));
    else {
      const count = (pred: (r: WarmResult) => boolean) => results.filter(pred).length;
      io.out(
        `  2xx ${count((r) => r.status !== null && r.status < 300)}, 3xx ${count((r) => r.status !== null && r.status >= 300 && r.status < 400)}, ` +
          `4xx ${count((r) => r.status !== null && r.status >= 400 && r.status < 500)}, 5xx/error ${failed.length}; slowest ${[...results].sort((a, b) => b.ms - a.ms)[0]?.ms ?? 0} ms`,
      );
      for (const r of results.filter((x) => x.status !== null && x.status >= 400 && x.status < 500)) io.out(`  note ${r.path} answered ${r.status}`);
      for (const r of failed) io.out(`FAIL ${r.path} ${r.status ?? r.error}`);
    }
    io.out(failed.length === 0 ? "warm-cache: done" : `warm-cache: ${failed.length} failure(s)`);
    return failed.length === 0 ? 0 : 1;
  } catch (err) {
    if (err instanceof UsageError || err instanceof LaunchGuardError) {
      io.err(`warm-cache: ${err.message}`);
      return 2;
    }
    io.err(`warm-cache: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

const isEntry = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(`warm-cache failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
