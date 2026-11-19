/**
 * Post-deploy check of the public Learn cache (phase-08 plan §12.7 "Post-deploy on dev", §9.3, §11 "CDN safety"; DoD
 * P8a "a second request returns x-vercel-cache: HIT"). Runs in post-deploy-dev.yml after a dev deployment, and by hand:
 *
 *   pnpm --filter web exec tsx scripts/qa/learn-cache.ts --base https://replay-chess-dev-replaychess007-1069.vercel.app
 *   pnpm --filter web exec tsx scripts/qa/learn-cache.ts --base http://localhost:3805 --local   (next start: x-nextjs-cache)
 *
 * Each of the 11 public Learn pages and each CAT-* read is requested twice:
 *   - the first answer is 200 (MISS, STALE or already HIT: someone else may have warmed it);
 *   - the second is a cache HIT (`x-vercel-cache` behind Vercel's edge, `x-nextjs-cache` with --local);
 *   - no response sets a cookie, and no CAT-* response varies on Cookie;
 *   - every CAT-* response names its cache tags (`Vercel-Cache-Tag`) and reports `dbq;desc="0"` once warm.
 * Exit 1 on any failure, with one line per failure. Stops at once on a production host (playchess.tech).
 * VERCEL_AUTOMATION_BYPASS_SECRET is sent when set (a protected deployment). Nothing is written.
 */

export const LEARN_PAGES = [
  "/legends",
  "/legends/paul-morphy",
  "/legends/positions",
  "/legends/positions/kasparov-topalov-1999",
  "/openings",
  "/openings/eco/c",
  "/openings/italian-game",
  "/learn/legends",
  "/learn/openings",
  "/openings/king-s-gambit-accepted-bishop-s-gambit",
  "/learn/openings/drill/italian-game",
] as const;

export const CAT_READS = [
  "/api/legends",
  "/api/openings",
  "/api/openings?q=c50",
  "/api/openings/italian-game",
  "/api/openings/index?family=c",
  "/api/positions?collection=legend-practice",
  "/api/positions?collection=legend:paul-morphy",
  "/api/positions/kasparov-topalov-1999",
] as const;

export type Answer = { status: number; headers: Record<string, string | undefined> };

/** The problems of one URL's two answers (empty = pass). */
export function judge(path: string, first: Answer, second: Answer, opts: { local: boolean }): string[] {
  const out: string[] = [];
  const cat = path.startsWith("/api/");
  const cacheHeader = opts.local ? "x-nextjs-cache" : "x-vercel-cache";
  if (first.status !== 200) out.push(`${path}: first request ${first.status}`);
  if (second.status !== 200) out.push(`${path}: second request ${second.status}`);
  // CAT-* JSON is cached by the CDN only: next start has no x-nextjs-cache for route handlers.
  if (!(opts.local && cat)) {
    const hit = (second.headers[cacheHeader] ?? "").toUpperCase();
    if (hit !== "HIT") out.push(`${path}: second request ${cacheHeader}=${second.headers[cacheHeader] ?? "(none)"}, expected HIT`);
  }
  for (const [i, a] of [first, second].entries()) {
    if (a.headers["set-cookie"]) out.push(`${path}: request ${i + 1} sets a cookie`);
  }
  if (cat) {
    if (/cookie/i.test(second.headers["vary"] ?? "")) out.push(`${path}: Vary: Cookie on a public read`);
    if (!second.headers["vercel-cache-tag"]) out.push(`${path}: no Vercel-Cache-Tag`);
    if (!/dbq;desc="0"/.test(second.headers["server-timing"] ?? "")) out.push(`${path}: Server-Timing has no dbq;desc="0" once warm (${second.headers["server-timing"] ?? "none"})`);
    if (!/public|s-maxage/.test(second.headers["cache-control"] ?? "")) out.push(`${path}: Cache-Control ${second.headers["cache-control"] ?? "(none)"} is not a public tier`);
  }
  return out;
}

export function parseArgs(argv: string[]): { base: string; local: boolean } {
  const i = argv.indexOf("--base");
  const base = (i >= 0 ? argv[i + 1] : process.env.E2E_BASE_URL) ?? "";
  if (!/^https?:\/\//.test(base)) throw new Error("usage: learn-cache.ts --base <https://dev-url> [--local]");
  if (/(^|\.)playchess\.tech(:|\/|$)/.test(new URL(base).host)) throw new Error("learn-cache.ts runs against dev or a local server, never production");
  return { base: base.replace(/\/$/, ""), local: argv.includes("--local") };
}

async function fetchAnswer(url: string): Promise<Answer> {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const res = await fetch(url, { redirect: "manual", headers: bypass ? { "x-vercel-protection-bypass": bypass } : {} });
  await res.arrayBuffer();
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
  return { status: res.status, headers };
}

async function main(): Promise<void> {
  const { base, local } = parseArgs(process.argv.slice(2));
  const problems: string[] = [];
  for (const path of [...LEARN_PAGES, ...CAT_READS]) {
    const first = await fetchAnswer(base + path);
    let second = await fetchAnswer(base + path);
    // An on-demand page's first reads may answer STALE while it regenerates; give it three more reads.
    for (let i = 0; i < 3 && (second.headers[local ? "x-nextjs-cache" : "x-vercel-cache"] ?? "").toUpperCase() === "STALE"; i++) second = await fetchAnswer(base + path);
    const p = judge(path, first, second, { local });
    problems.push(...p);
    console.log(`${p.length ? "FAIL" : "ok  "} ${path} ${first.headers[local ? "x-nextjs-cache" : "x-vercel-cache"] ?? "-"} → ${second.headers[local ? "x-nextjs-cache" : "x-vercel-cache"] ?? "-"}`);
  }
  if (problems.length) {
    console.error(`\nlearn-cache: ${problems.length} problem(s)\n${problems.join("\n")}`);
    process.exit(1);
  }
  console.log(`\nlearn-cache: ${LEARN_PAGES.length} pages and ${CAT_READS.length} CAT-* reads cached, cookie-free (${base})`);
}

if (process.argv[1] && /learn-cache\.ts$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
