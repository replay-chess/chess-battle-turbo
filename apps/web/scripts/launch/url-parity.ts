/**
 * URL parity (phase-13 plan §8.7, §7.12, §12.1 `url-parity` row; interface check R5). Every URL the old site published
 * (its three sitemaps) and the fixed legacy URL patterns must still lead somewhere sensible on the new site, in at most
 * one redirect.
 *
 *   cd apps/web
 *   # stage A (local, synthetic): the inventory from the rc-p13 catalogue + the legacy patterns, then the check against
 *   # the launch-edge build served on the local stack
 *   pnpm exec tsx scripts/launch/url-parity.ts inventory --local --base http://127.0.0.1:5900 [--out <file>]
 *   pnpm exec tsx scripts/launch/url-parity.ts check --base http://127.0.0.1:5900 --temporary-ok --clerk-dev [--report <file>]
 *   # after the restore (local rehearsal or the window): mark the legends the new catalogue does not list (D8-15) as
 *   # documented removals, read-only on DATABASE_URL (the new database), then check
 *   pnpm exec tsx scripts/launch/url-parity.ts removals --inventory <file> [--min-positions 8]
 *   # stage B (owner only, T-10 d): the real inventory from the live site (never run in stage A)
 *   LAUNCH_LIVE_READS=1 LAUNCH_ALLOWED_HOSTS=www.playchess.tech \
 *     pnpm exec tsx scripts/launch/url-parity.ts inventory --live --samples <samples.json>
 *   # stage B: rehearsals on next., then production at T+60 min and T+24 h
 *   LAUNCH_LIVE_READS=1 LAUNCH_ALLOWED_HOSTS=next.playchess.tech \
 *     pnpm exec tsx scripts/launch/url-parity.ts check --base https://next.playchess.tech --report launch/reports/url-parity-next.json
 *
 * Inventory (`launch/url-inventory.json` live, `launch/url-inventory.local.json` local; one `{ path, group }` per URL):
 *   - groups are the variant files' `urlClasses` keys: `sitemap-static`, `sitemap-legends`, `sitemap-openings`,
 *     `legacy-analysis`, `legacy-profile`, `legacy-position`, `legacy-try`, `legacy-game`, `legacy-join`,
 *     `legacy-tournament`;
 *   - `--live`: GET `https://www.playchess.tech/sitemap.xml`, `/sitemap-legends.xml`, `/sitemap-openings.xml` (only the
 *     path of each `<loc>` is kept) plus the legacy patterns with the sample refs of `--samples` (a JSON object with the
 *     keys of LEGACY_SAMPLE_KEYS; the owner takes them from the old-DB probe). Refused unless LAUNCH_LIVE_READS=1, the
 *     host is exactly www.playchess.tech and it is listed in LAUNCH_ALLOWED_HOSTS (D1's guard);
 *   - `--local` (SYNTHETIC, labelled so in the file): `sitemap-static` is the paths of the local server's own
 *     `/sitemap.xml` (`--base`, loopback only); `sitemap-legends` / `sitemap-openings` are what the OLD site's sitemap
 *     routes emit (the pre-P8 branch of app/sitemap-{legends,openings}.xml/route.ts: `/legends/<referenceId>` of every
 *     active, visible legend, `/openings/<referenceId>` of every active opening) read from the rc-p13 database
 *     (DATABASE_URL, loopback or LAUNCH_ALLOWED_HOSTS), so the new site's cuid → slug redirects are exercised; the
 *     legacy samples are real rows of that database (a game, a user, a public position); a table without rows (no
 *     tournaments before Phase 12) gets a cuid-shaped synthetic ref, marked `synthetic: true` on the entry.
 *
 * Check (GET only, redirects off, at most 2 hops followed, 5 requests a second at most against a non-loopback host):
 *
 *   ok        200 on the same path (and not the not-found template)
 *   moved     one 301/308 to a 200 page whose <link rel="canonical"> equals the final URL
 *   gated     302/303/307 to /sign-in?redirect_url=<the same path> (members-only legacy paths)
 *   chain     more than one redirect hop                                                   always a failure
 *   soft404   200 with the not-found template, or a redirect to /                          always a failure
 *   gone      404/410 (directly or after one hop)          a failure unless the entry carries a documented `removal`
 *   error     5xx, a network error, a redirect without Location or to another host        always a failure
 *
 * A URL passes when its class is in the selected launch variant's `urlClasses[group]` (launch/variants/*.json; Launch A
 * keeps catalogue URLs on the same path, class ok, and accepts a 308 too) and the class found no problem (a moved URL
 * whose canonical differs, a temporary redirect where a permanent one is due, a gated redirect that loses the path).
 * `--temporary-ok`: builds whose APP_ENV is not "production" answer the P8 learn redirects with 307 (D8-5:
 * lib/seo/redirect.ts `permanentIn`, config/redirects/p08.mjs); the local harness cannot build with APP_ENV=production,
 * so the local check accepts a 302/307 as `moved` and reports how many it accepted. Never used on next. or production.
 * `--clerk-dev`: a Clerk DEVELOPMENT instance (the local stack's) answers every cookieless HTML document request with a
 * 307 to its Frontend API handshake (`<slug>.clerk.accounts.dev/v1/client/handshake`: the dev-browser sync); a
 * production instance does not handshake a request without `__client_uat`, so a crawler gets the page. Locally the
 * check therefore sends the wildcard Accept header (NON_DOCUMENT_ACCEPT: not a document request in Clerk's eyes); the rest of the middleware is the same.
 * Loopback only, like --temporary-ok. Without it a handshake is reported by name.
 *
 * Exit codes: 0 no failure, 1 failures (each listed), 2 refused or usage. Nothing secret is read; the database URL is
 * never printed (D1's guard prints the host only).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertDbTargetAllowed, assertLiveReadsAllowed, isLoopbackHost, LaunchGuardError } from "./lib/guard";
import { readVariantFile, REPO_ROOT, selectedVariantId, VARIANT_IDS, type VariantId } from "./lib/variant";

// ── Constants ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const LIVE_HOST = "www.playchess.tech";
export const LIVE_ORIGIN = `https://${LIVE_HOST}`;
export const SITEMAPS = { "sitemap-static": "/sitemap.xml", "sitemap-legends": "/sitemap-legends.xml", "sitemap-openings": "/sitemap-openings.xml" } as const;
export const INVENTORY_GROUPS = [
  "sitemap-static",
  "sitemap-legends",
  "sitemap-openings",
  "legacy-analysis",
  "legacy-profile",
  "legacy-position",
  "legacy-try",
  "legacy-game",
  "legacy-join",
  "legacy-tournament",
] as const;
export type InventoryGroup = (typeof INVENTORY_GROUPS)[number];
export const LEGACY_SAMPLE_KEYS = ["analysis", "profile", "position", "game", "join", "tournament"] as const;
export type LegacySampleKey = (typeof LEGACY_SAMPLE_KEYS)[number];
/** The fixed legacy patterns of §8.7 step 1 (`/try/<x>` needs no sample). */
export const LEGACY_PATTERNS: Readonly<Record<LegacySampleKey | "try", { group: InventoryGroup; path: (ref: string) => string }>> = {
  analysis: { group: "legacy-analysis", path: (r) => `/analysis/${r}` },
  profile: { group: "legacy-profile", path: (r) => `/profile/${r}` },
  position: { group: "legacy-position", path: (r) => `/position/${r}` },
  try: { group: "legacy-try", path: (r) => `/try/${r}` },
  game: { group: "legacy-game", path: (r) => `/game/${r}` },
  join: { group: "legacy-join", path: (r) => `/join/${r}` },
  tournament: { group: "legacy-tournament", path: (r) => `/tournament/${r}` },
};
export const TRY_SAMPLE = "x";
export const DEFAULT_RATE = 5;
/** Loopback targets may go faster (the local stack); a live host never above DEFAULT_RATE (plan §8.7). */
export const MAX_LOOPBACK_RATE = 50;
export const REQUEST_TIMEOUT_MS = 30_000;
export const USER_AGENT = "ReplayChess-launch-url-parity/1";
export const LOCAL_INVENTORY = "launch/url-inventory.local.json";
export const LIVE_INVENTORY = "launch/url-inventory.json";
/** The canonical host the pages name (plan §7.8; CANONICAL_HOST, interface check §7). */
export const DEFAULT_CANONICAL_HOST = "www.playchess.tech"; // fix-r32: the production site (lib/public-origin.ts PRODUCTION_ORIGIN)
/**
 * Other hosts a canonical may name: the apex. Phase 10's profile pages (`/@u`, `/u/*`, `/p/*`) name
 * `https://playchess.tech/@u` (copy notes §4.0: the link people share; the pages are noindex), and the apex answers one
 * 308 to www (plan §7.8). Found by the merged-tree rehearsal with `account-v3` on (P13 merge onto dev); whether those
 * pages should name www instead is an owner question (launch.md §6 known issues).
 */
export const EXTRA_CANONICAL_HOSTS: readonly string[] = ["playchess.tech"];

export type UrlClass = "ok" | "moved" | "gated" | "chain" | "soft404" | "gone" | "error";
const ALWAYS_FAIL: ReadonlySet<UrlClass> = new Set(["chain", "soft404", "error"]);

export interface InventoryEntry {
  path: string;
  group: InventoryGroup;
  /** A cuid-shaped placeholder (no row to sample in the local database). */
  synthetic?: true;
  /** A documented removal: `gone` passes for this URL (plan §8.7: none expected). */
  removal?: string;
}

export interface Inventory {
  $comment?: string;
  version: 1;
  source: "local" | "live";
  synthetic: boolean;
  generatedAt: string;
  counts: Partial<Record<InventoryGroup, number>>;
  urls: InventoryEntry[];
}

// ── Small helpers ───────────────────────────────────────────────────────────────────────────────────────────────────

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Spaces calls `1000 / perSecond` ms apart (sequential callers; the first call never waits). */
export class RateLimiter {
  private next = 0;
  private readonly interval: number;
  constructor(
    perSecond: number,
    private readonly clock: () => number = Date.now,
    private readonly wait: (ms: number) => Promise<void> = sleep,
  ) {
    if (!(perSecond > 0)) throw new UsageError("the rate must be a positive number of requests a second");
    this.interval = 1000 / perSecond;
  }
  async take(): Promise<void> {
    // The next slot counts from the moment this call actually goes (a late timer pushes it on; an early one waits the
    // rest), so no two consecutive requests are ever closer than the interval (INTEGRATE-3).
    let now = this.clock();
    while (now < this.next) {
      await this.wait(this.next - now);
      now = this.clock();
    }
    this.next = now + this.interval;
  }
}

/** The `<loc>` values of a sitemap or a sitemap index (entities decoded). */
export function sitemapLocs(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    out.push(m[1]!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&"));
  }
  return out;
}

/** The path (+ query) of a sitemap URL, or null when it is not an http(s) URL. */
export function pathOfLoc(loc: string): string | null {
  try {
    const u = new URL(loc);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.pathname}${u.search}`;
  } catch {
    return null;
  }
}

/** Same site: the same host, or both loopback (127.0.0.1, localhost and ::1 are one machine). */
export function sameSite(a: URL, b: URL): boolean {
  const ha = a.hostname.toLowerCase();
  const hb = b.hostname.toLowerCase();
  if (isLoopbackHost(ha) && isLoopbackHost(hb)) return a.port === b.port;
  return ha === hb && a.protocol === b.protocol && a.port === b.port;
}

function normalisePath(p: string): string {
  return p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
}

/** The attributes of every `<link …>` tag, lower-cased names. */
function linkTags(html: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  for (const m of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs: Record<string, string> = {};
    for (const a of m[1]!.matchAll(/([a-zA-Z:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs[a[1]!.toLowerCase()] = (a[3] ?? a[4] ?? a[5] ?? "").replace(/&amp;/g, "&");
    }
    out.push(attrs);
  }
  return out;
}

/** The page's `<link rel="canonical" href>`, or null. */
export function canonicalOf(html: string): string | null {
  const tag = linkTags(html).find((t) => (t.rel ?? "").toLowerCase().split(/\s+/).includes("canonical"));
  return tag?.href ?? null;
}

/**
 * The not-found template, served with 200 (a soft 404): the site's not-found pages carry `data-testid="nf-frame-…"` /
 * `"not-found-…"` (app/_p11/not-found.p11-on.tsx) and every not-found title reads "… Not Found" or "… Doesn't Exist"
 * (the root 404, "Player Not Found", the join page's "This Game Doesn't Exist").
 */
export function isNotFoundTemplate(html: string): boolean {
  if (/data-testid="(nf-frame-[a-z-]+|not-found-[a-z-]+)"/.test(html)) return true;
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? "";
  return /\bnot found\b|doesn[’']t exist|\b404\b/i.test(title);
}

/** Clerk's handshake endpoint on a development instance's Frontend API (`<slug>.clerk.accounts.dev/v1/client/handshake`). */
export function isClerkDevHandshake(u: URL): boolean {
  return u.hostname.toLowerCase().endsWith(".clerk.accounts.dev") && u.pathname.startsWith("/v1/client/handshake");
}

function isSignIn(u: URL): boolean {
  return u.pathname === "/sign-in" || u.pathname.startsWith("/sign-in/");
}

// ── HTTP ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Hop {
  url: string;
  status: number;
  location?: string;
}

export interface GetResult {
  status: number;
  location: string | null;
  /** The body, read only for a 200 text/html answer (soft 404 and canonical checks). */
  html: string | null;
}

export type Getter = (url: URL) => Promise<GetResult>;

/** What a crawler sends (the default), and what the local `--clerk-dev` check sends instead (see CheckOptions). */
export const DOCUMENT_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
export const NON_DOCUMENT_ACCEPT = "*/*";

/** GET with redirects off; the body is read only for a 200 HTML answer. */
export function httpGetter(opts: { fetchImpl?: typeof fetch; limiter: RateLimiter; timeoutMs?: number; accept?: string }): Getter {
  const f = opts.fetchImpl ?? globalThis.fetch;
  return async (url) => {
    await opts.limiter.take();
    const res = await f(url.href, {
      method: "GET",
      redirect: "manual",
      headers: { "user-agent": USER_AGENT, accept: opts.accept ?? DOCUMENT_ACCEPT },
      signal: AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
    const type = res.headers.get("content-type") ?? "";
    let html: string | null = null;
    if (res.status === 200 && /html/i.test(type)) html = await res.text();
    else await res.body?.cancel().catch(() => undefined);
    return { status: res.status, location: res.headers.get("location"), html };
  };
}

// ── Classification ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface CheckOptions {
  /** Accept 302/307 where a permanent redirect is due (non-production builds; see the header). */
  temporaryOk: boolean;
  /** Hosts a page's canonical URL may name besides the checked host (default www.playchess.tech). */
  canonicalHosts: readonly string[];
}

export interface Outcome {
  path: string;
  group: InventoryGroup;
  cls: UrlClass;
  hops: Hop[];
  /** Why a class that is otherwise allowed does not pass (canonical mismatch, temporary redirect, …). */
  problems: string[];
  /** A temporary redirect accepted because of --temporary-ok. */
  temporaryAccepted?: boolean;
  pass: boolean;
  synthetic?: boolean;
}

const PERMANENT = new Set([301, 308]);
const TEMPORARY = new Set([302, 303, 307]);

function canonicalProblem(html: string, final: URL, base: URL, opts: CheckOptions): string | null {
  const href = canonicalOf(html);
  if (!href) return "no <link rel=canonical> on the final page";
  let c: URL;
  try {
    c = new URL(href, final);
  } catch {
    return `canonical ${href} does not parse`;
  }
  const host = c.hostname.toLowerCase();
  const hostOk = sameSite(c, base) || opts.canonicalHosts.includes(host);
  const pathOk = normalisePath(c.pathname) === normalisePath(final.pathname) && c.search === final.search;
  if (hostOk && pathOk) return null;
  return `canonical ${c.host}${c.pathname}${c.search} ≠ final ${final.pathname}${final.search}`;
}

/** Classifies one inventory URL on `base` (§8.7 step 2). Never throws: a network failure is class `error`. */
export async function classify(entry: InventoryEntry, base: URL, get: Getter, opts: CheckOptions): Promise<Omit<Outcome, "pass">> {
  const hops: Hop[] = [];
  const problems: string[] = [];
  const done = (cls: UrlClass, extra: Partial<Outcome> = {}) => ({ path: entry.path, group: entry.group, cls, hops, problems, ...(entry.synthetic ? { synthetic: true } : {}), ...extra });
  const start = new URL(entry.path, base);
  let r0: GetResult;
  try {
    r0 = await get(start);
  } catch (err) {
    problems.push(`request failed: ${err instanceof Error ? err.message : String(err)}`);
    return done("error");
  }
  hops.push({ url: `${start.pathname}${start.search}`, status: r0.status, ...(r0.location ? { location: r0.location } : {}) });
  if (r0.status === 200) {
    if (r0.html !== null && isNotFoundTemplate(r0.html)) {
      problems.push("200 with the not-found template");
      return done("soft404");
    }
    return done("ok");
  }
  if (r0.status === 404 || r0.status === 410) return done("gone");
  if (!PERMANENT.has(r0.status) && !TEMPORARY.has(r0.status)) {
    problems.push(`status ${r0.status}`);
    return done("error");
  }
  if (!r0.location) {
    problems.push(`${r0.status} without a Location header`);
    return done("error");
  }
  let next: URL;
  try {
    next = new URL(r0.location, start);
  } catch {
    problems.push(`Location ${r0.location} does not parse`);
    return done("error");
  }
  if (isSignIn(next)) {
    if (!sameSite(next, base)) problems.push(`sign-in on another host (${next.host})`);
    if (PERMANENT.has(r0.status)) problems.push(`a permanent ${r0.status} to /sign-in (browsers would cache it for signed-in members)`);
    const back = next.searchParams.get("redirect_url");
    let backPath: string | null = null;
    try {
      backPath = back ? new URL(back, base).pathname : null;
    } catch {
      backPath = null;
    }
    if (backPath !== start.pathname) problems.push(`redirect_url ${back ?? "(none)"} does not lead back to ${start.pathname}`);
    return done("gated");
  }
  if (normalisePath(next.pathname) === "/" && normalisePath(start.pathname) !== "/") {
    problems.push("redirect to the home page");
    return done("soft404");
  }
  if (!sameSite(next, base)) {
    problems.push(
      isClerkDevHandshake(next)
        ? `Clerk development-instance handshake (${next.host}): a dev instance answers every cookieless page request so; check a local build with --clerk-dev`
        : `redirect to another host (${next.host})`,
    );
    return done("error");
  }
  let r1: GetResult;
  try {
    r1 = await get(next);
  } catch (err) {
    problems.push(`request failed after the redirect: ${err instanceof Error ? err.message : String(err)}`);
    return done("error");
  }
  hops.push({ url: `${next.pathname}${next.search}`, status: r1.status, ...(r1.location ? { location: r1.location } : {}) });
  if (PERMANENT.has(r1.status) || TEMPORARY.has(r1.status)) {
    // §8.7: "follow at most 2 hops"; the second hop is fetched only to report where the chain ends.
    if (r1.location) {
      try {
        const third = new URL(r1.location, next);
        if (sameSite(third, base) && !isSignIn(third)) {
          const r2 = await get(third);
          hops.push({ url: `${third.pathname}${third.search}`, status: r2.status, ...(r2.location ? { location: r2.location } : {}) });
        }
      } catch {
        // the chain is already a failure; a bad third hop adds nothing
      }
    }
    problems.push(`${hops.length - 1} redirect hops`);
    return done("chain");
  }
  if (r1.status === 404 || r1.status === 410) {
    problems.push(`redirects to a missing page (${r1.status})`);
    return done("gone");
  }
  if (r1.status !== 200) {
    problems.push(`redirect target answered ${r1.status}`);
    return done("error");
  }
  if (r1.html !== null && isNotFoundTemplate(r1.html)) {
    problems.push("redirect to the not-found template");
    return done("soft404");
  }
  let temporaryAccepted = false;
  if (TEMPORARY.has(r0.status)) {
    if (opts.temporaryOk) temporaryAccepted = true;
    else problems.push(`temporary ${r0.status} where a permanent 301/308 is due`);
  }
  if (r1.html === null) problems.push("the redirect target is not an HTML page");
  else {
    const c = canonicalProblem(r1.html, next, base, opts);
    if (c) problems.push(c);
  }
  return done("moved", temporaryAccepted ? { temporaryAccepted: true } : {});
}

/** Pass rule: the class is allowed for the group by the variant, and the class found no problem (§8.7). */
export function passes(o: Omit<Outcome, "pass">, allowed: Readonly<Record<string, readonly string[]>>, entry: InventoryEntry): boolean {
  if (ALWAYS_FAIL.has(o.cls)) return false;
  if (o.cls === "gone") return typeof entry.removal === "string" && entry.removal.trim() !== "";
  const list = allowed[o.group] ?? [];
  return list.includes(o.cls) && o.problems.length === 0;
}

export interface CheckReport {
  base: string;
  variant: VariantId;
  inventory: string;
  startedAt: string;
  finishedAt: string;
  rate: number;
  temporaryOk: boolean;
  total: number;
  failures: number;
  temporaryAccepted: number;
  byGroup: Record<string, Record<string, number>>;
  failed: Outcome[];
}

export async function runCheck(args: {
  base: URL;
  inventory: Inventory;
  inventoryLabel: string;
  variant: VariantId;
  allowed: Readonly<Record<string, readonly string[]>>;
  get: Getter;
  opts: CheckOptions;
  rate: number;
  onProgress?: (done: number, total: number) => void;
}): Promise<{ report: CheckReport; outcomes: Outcome[] }> {
  const startedAt = new Date().toISOString();
  const outcomes: Outcome[] = [];
  let i = 0;
  for (const entry of args.inventory.urls) {
    const o = await classify(entry, args.base, args.get, args.opts);
    outcomes.push({ ...o, pass: passes(o, args.allowed, entry) });
    i++;
    if (args.onProgress && (i % 250 === 0 || i === args.inventory.urls.length)) args.onProgress(i, args.inventory.urls.length);
  }
  const byGroup: Record<string, Record<string, number>> = {};
  for (const o of outcomes) {
    const g = (byGroup[o.group] ??= {});
    g[o.cls] = (g[o.cls] ?? 0) + 1;
    if (!o.pass) g.fail = (g.fail ?? 0) + 1;
  }
  const failed = outcomes.filter((o) => !o.pass);
  return {
    outcomes,
    report: {
      base: args.base.origin,
      variant: args.variant,
      inventory: args.inventoryLabel,
      startedAt,
      finishedAt: new Date().toISOString(),
      rate: args.rate,
      temporaryOk: args.opts.temporaryOk,
      total: outcomes.length,
      failures: failed.length,
      temporaryAccepted: outcomes.filter((o) => o.temporaryAccepted).length,
      byGroup,
      failed,
    },
  };
}

// ── Inventory ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Loads and validates an inventory file (shape, groups, unique paths). */
export function readInventory(file: string): Inventory {
  const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Inventory>;
  if (raw.version !== 1 || !Array.isArray(raw.urls)) throw new UsageError(`${file}: not a version 1 inventory`);
  const seen = new Set<string>();
  for (const e of raw.urls) {
    if (!e || typeof e.path !== "string" || !e.path.startsWith("/")) throw new UsageError(`${file}: an entry has no absolute path`);
    if (!(INVENTORY_GROUPS as readonly string[]).includes(e.group)) throw new UsageError(`${file}: ${e.path} has unknown group ${String(e.group)}`);
    if (seen.has(e.path)) throw new UsageError(`${file}: ${e.path} is listed twice`);
    seen.add(e.path);
  }
  return raw as Inventory;
}

/** Builds the inventory object: entries de-duplicated by path (the first group wins), counts per group. */
export function buildInventory(source: "local" | "live", entries: InventoryEntry[], comment: string): Inventory {
  const seen = new Set<string>();
  const urls: InventoryEntry[] = [];
  for (const e of entries) {
    if (seen.has(e.path)) continue;
    seen.add(e.path);
    urls.push(e);
  }
  const counts: Partial<Record<InventoryGroup, number>> = {};
  for (const e of urls) counts[e.group] = (counts[e.group] ?? 0) + 1;
  return { $comment: comment, version: 1, source, synthetic: source === "local", generatedAt: new Date().toISOString(), counts, urls };
}

/** One URL per line, so a regenerated inventory diffs line by line. */
export function serialiseInventory(inv: Inventory): string {
  const { urls, ...head } = inv;
  const headJson = JSON.stringify(head, null, 2).replace(/\n}$/, "");
  const lines = urls.map((u) => `    ${JSON.stringify(u)}`);
  return `${headJson},\n  "urls": [\n${lines.join(",\n")}\n  ]\n}\n`;
}

/** The legacy entries for a set of sample refs (`try` uses TRY_SAMPLE). */
export function legacyEntries(samples: Readonly<Record<LegacySampleKey, { ref: string; synthetic?: boolean }>>): InventoryEntry[] {
  const out: InventoryEntry[] = [];
  for (const key of ["analysis", "profile", "position", "try", "game", "join", "tournament"] as const) {
    const pattern = LEGACY_PATTERNS[key];
    if (key === "try") {
      out.push({ path: pattern.path(TRY_SAMPLE), group: pattern.group });
      continue;
    }
    const s = samples[key];
    out.push({ path: pattern.path(encodeURIComponent(s.ref)), group: pattern.group, ...(s.synthetic ? { synthetic: true as const } : {}) });
  }
  return out;
}

async function fetchSitemapPaths(origin: URL, sitemapPath: string, get: (url: URL) => Promise<string>): Promise<string[]> {
  const xml = await get(new URL(sitemapPath, origin));
  const locs = sitemapLocs(xml);
  if (/<sitemapindex\b/.test(xml)) {
    const nested: string[] = [];
    for (const loc of locs) {
      const p = pathOfLoc(loc);
      if (p) nested.push(...(await fetchSitemapPaths(origin, p, get)));
    }
    return nested;
  }
  return locs.map(pathOfLoc).filter((p): p is string => p !== null);
}

function textGetter(limiter: RateLimiter, fetchImpl: typeof fetch = globalThis.fetch): (url: URL) => Promise<string> {
  return async (url) => {
    await limiter.take();
    const res = await fetchImpl(url.href, { redirect: "error", headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`GET ${url.pathname} answered ${res.status}`);
    return res.text();
  };
}

/** A deterministic cuid-shaped placeholder for a table without rows (never a real ref). */
export function syntheticRef(key: string): string {
  const body = Buffer.from(`replaychess-launch-${key}-synthetic`).toString("hex").replace(/[^a-z0-9]/g, "").slice(0, 24);
  return `c${body}`;
}

type RawDb = { $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T> };

/** The local catalogue and samples (stage A): what the OLD sitemap routes would list, read from the rc-p13 database. */
export async function localCatalogue(db: RawDb): Promise<{ legends: string[]; openings: string[]; samples: Record<LegacySampleKey, { ref: string; synthetic?: boolean }> }> {
  const col = async (sql: string) => (await db.$queryRawUnsafe<{ v: string }[]>(sql)).map((r) => r.v);
  const one = async (sql: string) => (await col(sql))[0] ?? null;
  const legends = await col(`SELECT "referenceId" AS v FROM legends WHERE "isActive" AND "isVisible" ORDER BY name, id`);
  const openings = await col(`SELECT "referenceId" AS v FROM openings WHERE "isActive" ORDER BY eco, name, id`);
  const pick = async (key: LegacySampleKey, sql: string) => {
    const ref = await one(sql);
    return ref ? { ref } : { ref: syntheticRef(key), synthetic: true };
  };
  const finishedGame = `SELECT g."referenceId" AS v FROM games g JOIN game_analyses a ON a."gameId" = g.id ORDER BY g.id LIMIT 1`;
  const samples = {
    analysis: await pick("analysis", finishedGame),
    profile: await pick("profile", `SELECT "referenceId" AS v FROM users WHERE "isActive" AND "googleId" NOT LIKE 'system:%' ORDER BY id LIMIT 1`),
    position: await pick("position", `SELECT "referenceId" AS v FROM chess_positions WHERE "verifiedAt" IS NOT NULL ORDER BY id LIMIT 1`),
    game: await pick("game", finishedGame),
    join: await pick("join", finishedGame),
    tournament: await pick("tournament", `SELECT "referenceId" AS v FROM tournaments ORDER BY id LIMIT 1`),
  };
  return { legends, openings, samples };
}

export const LOCAL_COMMENT =
  "SYNTHETIC local URL inventory (phase-13 plan §8.7; interface check R5), built by `url-parity.ts inventory --local` from the rc-p13 Docker database and the local server's /sitemap.xml: sitemap-legends and sitemap-openings are what the OLD site's sitemap routes emit (/legends/<referenceId>, /openings/<referenceId>), the legacy entries use real local rows (a cuid-shaped placeholder where the table is empty, marked synthetic). Not the live inventory: the owner builds launch/url-inventory.json at T-10 d with `inventory --live`.";
export const LIVE_COMMENT =
  "Live URL inventory of www.playchess.tech (phase-13 plan §8.7 step 1), built by `url-parity.ts inventory --live` from the old site's three sitemaps and the legacy patterns with the owner's sample refs.";

export function parseSamples(raw: unknown): Record<LegacySampleKey, { ref: string }> {
  if (!raw || typeof raw !== "object") throw new UsageError("--samples must hold a JSON object");
  const o = raw as Record<string, unknown>;
  const out = {} as Record<LegacySampleKey, { ref: string }>;
  for (const k of LEGACY_SAMPLE_KEYS) {
    const v = o[k];
    if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(v)) throw new UsageError(`--samples: "${k}" must be a ref (letters, digits, - and _)`);
    out[k] = { ref: v };
  }
  return out;
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Io {
  out(line: string): void;
  err(line: string): void;
}
const processIo: Io = { out: (l) => process.stdout.write(`${l}\n`), err: (l) => process.stderr.write(`${l}\n`) };

function opt(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new UsageError(`${name} needs a value`);
  return v;
}

const USAGE = `usage: url-parity.ts inventory --local --base <loopback origin> [--out <file>]
       url-parity.ts inventory --live --samples <file.json> [--out <file>]     (owner, stage B: LAUNCH_LIVE_READS=1)
       url-parity.ts check --base <origin> [--inventory <file>] [--variant full|early|launch-a] [--rate <n>]
       url-parity.ts removals [--inventory <file>] [--min-positions 8]   (marks hidden legends, read-only on DATABASE_URL)
                           [--temporary-ok] [--clerk-dev] [--report <file>] [--only <group,…>] [--limit <n>] [--json]`;

function resolveRepoPath(p: string): string {
  return path.isAbsolute(p) ? p : path.resolve(REPO_ROOT, p);
}

/** The base origin of a check: loopback, or a live host the guard admits (LAUNCH_LIVE_READS=1 + LAUNCH_ALLOWED_HOSTS). */
export function checkBase(raw: string, env: Record<string, string | undefined>): URL {
  assertLiveReadsAllowed(raw, { env, label: "--base" });
  const u = new URL(raw);
  if (u.pathname !== "/" || u.search || u.username || u.password) throw new UsageError("--base must be an origin (no path, query or credentials)");
  return u;
}

export function rateFor(base: URL, raw: string | undefined): number {
  const rate = raw === undefined ? DEFAULT_RATE : Number(raw);
  if (!Number.isFinite(rate) || rate <= 0) throw new UsageError("--rate must be a positive number");
  const max = isLoopbackHost(base.hostname) ? MAX_LOOPBACK_RATE : DEFAULT_RATE;
  if (rate > max) throw new UsageError(`--rate ${rate} is above ${max} requests a second for ${base.hostname}`);
  return rate;
}

export interface Deps {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  io?: Io;
  /** Opens the catalogue database (default: Prisma on DATABASE_URL / DIRECT_URL after D1's guard). */
  openDb?: () => Promise<{ db: RawDb; close: () => Promise<void> }>;
  clock?: () => number;
  wait?: (ms: number) => Promise<void>;
}

async function defaultOpenDb(env: Record<string, string | undefined>): Promise<{ db: RawDb; close: () => Promise<void> }> {
  const url = env.DIRECT_URL || env.DATABASE_URL;
  assertDbTargetAllowed(url, { env, label: "DATABASE_URL", lists: ["LAUNCH_ALLOWED_HOSTS"] });
  const { createPrismaClient } = await import("@repo/db");
  const db = createPrismaClient({ datasourceUrl: url! });
  return { db, close: () => db.$disconnect() };
}

/**
 * The documented removals (plan §8.7 "gone only for documented removals"; verify-1 plan-completeness F5): a legend the
 * old site listed that the new catalogue does not show is a 404 by design (D8-15: a legend needs `minPositions` active,
 * verified positions or one published lesson; production 8). Read-only, on the NEW database after the restore.
 * Returns ref → reason for every `/legends/<ref>` legend that is hidden there.
 */
export async function hiddenLegendRemovals(db: RawDb, minPositions: number): Promise<Map<string, string>> {
  const rows = await db.$queryRawUnsafe<{ ref: string; positions: number; lessons: number; active: boolean; visible: boolean }[]>(
    `SELECT l."referenceId" AS ref, l."isActive" AS active, l."isVisible" AS visible,
            (SELECT count(*) FROM chess_positions p WHERE p."isActive" AND p."verifiedAt" IS NOT NULL
               AND (p."whitePlayerId" = l.id OR p."blackPlayerId" = l.id))::int AS positions,
            (SELECT count(*) FROM lessons s WHERE s."legendId" = l.id AND s."isPublished")::int AS lessons
       FROM legends l`,
  );
  const out = new Map<string, string>();
  for (const r of rows) {
    if (!r.active || !r.visible) out.set(r.ref, `legend not shown: ${!r.active ? "inactive" : "hidden by an admin"}`);
    else if (r.positions < minPositions && r.lessons < 1) out.set(r.ref, `legend not listed (D8-15): ${r.positions} positions < ${minPositions} and no lesson`);
  }
  return out;
}

/** Marks the inventory's `/legends/<ref>` entries of hidden legends with their removal reason; returns how many. */
export function applyRemovals(inv: Inventory, removals: ReadonlyMap<string, string>): number {
  let n = 0;
  for (const e of inv.urls) {
    const m = /^\/legends\/(c[a-z0-9]{20,31})$/.exec(e.path);
    const reason = m ? removals.get(m[1]!) : undefined;
    if (reason) {
      e.removal = reason;
      n++;
    } else if (e.removal?.startsWith("legend not")) delete e.removal; // a legend that became visible again
  }
  return n;
}

async function removalsCommand(args: readonly string[], deps: Required<Pick<Deps, "env" | "io">> & Deps): Promise<number> {
  const { env, io } = deps;
  const file = resolveRepoPath(opt(args, "--inventory") ?? LIVE_INVENTORY);
  const minRaw = opt(args, "--min-positions") ?? "8";
  const minPositions = Number(minRaw);
  if (!Number.isInteger(minPositions) || minPositions < 0) throw new UsageError("--min-positions must be a whole number (production: 8)");
  const inv = readInventory(file);
  const { db, close } = await (deps.openDb ?? (() => defaultOpenDb(env)))();
  let n: number;
  try {
    n = applyRemovals(inv, await hiddenLegendRemovals(db, minPositions));
  } finally {
    await close();
  }
  writeFileSync(file, serialiseInventory(inv));
  io.out(`removals: ${n} hidden legend URL(s) marked as documented removals (min positions ${minPositions}) → ${path.relative(REPO_ROOT, file) || file}`);
  return 0;
}

async function inventoryCommand(args: readonly string[], deps: Required<Pick<Deps, "env" | "io">> & Deps): Promise<number> {
  const { env, io } = deps;
  const live = args.includes("--live");
  const local = args.includes("--local");
  if (live === local) throw new UsageError("inventory needs exactly one of --local or --live");
  const out = resolveRepoPath(opt(args, "--out") ?? (live ? LIVE_INVENTORY : LOCAL_INVENTORY));
  let entries: InventoryEntry[];
  let comment: string;
  if (live) {
    // Owner only (stage B, T-10 d). The guard refuses without LAUNCH_LIVE_READS=1 and the listed host.
    // The origin is the constant LIVE_ORIGIN (www.playchess.tech): no flag can point the live inventory elsewhere.
    assertLiveReadsAllowed(LIVE_ORIGIN, { env, label: "live site" });
    const samplesFile = opt(args, "--samples");
    if (!samplesFile) throw new UsageError("inventory --live needs --samples <file.json> (keys: analysis, profile, position, game, join, tournament)");
    const samples = parseSamples(JSON.parse(readFileSync(resolveRepoPath(samplesFile), "utf8")));
    const get = textGetter(new RateLimiter(DEFAULT_RATE, deps.clock, deps.wait), deps.fetchImpl);
    const origin = new URL(LIVE_ORIGIN);
    entries = [];
    for (const [group, p] of Object.entries(SITEMAPS) as [InventoryGroup, string][]) {
      for (const pathOnly of await fetchSitemapPaths(origin, p, get)) entries.push({ path: pathOnly, group });
    }
    entries.push(...legacyEntries(samples));
    comment = LIVE_COMMENT;
  } else {
    const baseRaw = opt(args, "--base");
    if (!baseRaw) throw new UsageError("inventory --local needs --base http://127.0.0.1:<port> (the local server whose /sitemap.xml is read)");
    const base = new URL(baseRaw);
    if (!isLoopbackHost(base.hostname)) throw new UsageError("inventory --local reads a loopback server only (--base http://127.0.0.1:<port>)");
    const get = textGetter(new RateLimiter(MAX_LOOPBACK_RATE, deps.clock, deps.wait), deps.fetchImpl);
    const staticPaths = await fetchSitemapPaths(base, SITEMAPS["sitemap-static"], get);
    const { db, close } = await (deps.openDb ?? (() => defaultOpenDb(env)))();
    try {
      const cat = await localCatalogue(db);
      entries = [
        ...staticPaths.map((p) => ({ path: p, group: "sitemap-static" as const })),
        ...cat.legends.map((r) => ({ path: `/legends/${r}`, group: "sitemap-legends" as const })),
        ...cat.openings.map((r) => ({ path: `/openings/${r}`, group: "sitemap-openings" as const })),
        ...legacyEntries(cat.samples),
      ];
    } finally {
      await close();
    }
    comment = LOCAL_COMMENT;
  }
  const inv = buildInventory(live ? "live" : "local", entries, comment);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, serialiseInventory(inv));
  io.out(`inventory (${inv.source}${inv.synthetic ? ", synthetic" : ""}): ${inv.urls.length} URLs → ${path.relative(REPO_ROOT, out) || out}`);
  for (const g of INVENTORY_GROUPS) if (inv.counts[g]) io.out(`  ${g.padEnd(18)} ${inv.counts[g]}`);
  const synthetic = inv.urls.filter((u) => u.synthetic).map((u) => u.path);
  if (synthetic.length) io.out(`  synthetic refs (no row to sample): ${synthetic.join(", ")}`);
  return 0;
}

async function checkCommand(args: readonly string[], deps: Required<Pick<Deps, "env" | "io">> & Deps): Promise<number> {
  const { env, io } = deps;
  const baseRaw = opt(args, "--base");
  if (!baseRaw) throw new UsageError("check needs --base <origin>");
  const base = checkBase(baseRaw, env);
  const loopback = isLoopbackHost(base.hostname);
  const temporaryOk = args.includes("--temporary-ok");
  if (temporaryOk && !loopback) throw new UsageError("--temporary-ok is for the local harness only (production answers 308)");
  const clerkDev = args.includes("--clerk-dev");
  if (clerkDev && !loopback) throw new UsageError("--clerk-dev is for the local harness only (next. and production use the production Clerk instance)");
  const rate = rateFor(base, opt(args, "--rate"));
  const invFile = resolveRepoPath(opt(args, "--inventory") ?? (loopback ? LOCAL_INVENTORY : LIVE_INVENTORY));
  let inventory = readInventory(invFile);
  const only = opt(args, "--only");
  if (only) {
    const groups = only.split(",").map((g) => g.trim());
    for (const g of groups) if (!(INVENTORY_GROUPS as readonly string[]).includes(g)) throw new UsageError(`--only: unknown group ${g}`);
    inventory = { ...inventory, urls: inventory.urls.filter((u) => groups.includes(u.group)) };
  }
  const limitRaw = opt(args, "--limit");
  if (limitRaw !== undefined) {
    const n = Number(limitRaw);
    if (!Number.isInteger(n) || n < 1) throw new UsageError("--limit must be a positive integer");
    inventory = { ...inventory, urls: inventory.urls.slice(0, n) };
  }
  const variantRaw = opt(args, "--variant");
  if (variantRaw !== undefined && !(VARIANT_IDS as readonly string[]).includes(variantRaw)) throw new UsageError(`--variant takes ${VARIANT_IDS.join(", ")}`);
  const variant = (variantRaw as VariantId | undefined) ?? selectedVariantId();
  const allowed = readVariantFile(variant).urlClasses;
  const canonicalHosts = [...new Set([DEFAULT_CANONICAL_HOST, ...EXTRA_CANONICAL_HOSTS, (env.CANONICAL_HOST ?? "").trim().toLowerCase()].filter(Boolean))];
  const limiter = new RateLimiter(rate, deps.clock, deps.wait);
  const get = httpGetter({ fetchImpl: deps.fetchImpl, limiter, accept: clerkDev ? NON_DOCUMENT_ACCEPT : DOCUMENT_ACCEPT });
  io.out(
    `url-parity check: ${inventory.urls.length} URLs on ${base.origin}, variant ${variant}, ${rate} req/s` +
      `${temporaryOk ? ", temporary redirects accepted (local build)" : ""}${clerkDev ? `, Accept ${NON_DOCUMENT_ACCEPT} (Clerk development instance)` : ""}`,
  );
  const { report } = await runCheck({
    base,
    inventory,
    inventoryLabel: path.relative(REPO_ROOT, invFile) || invFile,
    variant,
    allowed,
    get,
    opts: { temporaryOk, canonicalHosts },
    rate,
    onProgress: (n, total) => io.err(`  … ${n}/${total}`),
  });
  const reportFile = opt(args, "--report");
  if (reportFile) {
    const f = resolveRepoPath(reportFile);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, `${JSON.stringify(report, null, 2)}\n`);
    io.out(`report → ${path.relative(REPO_ROOT, f) || f}`);
  }
  if (args.includes("--json")) io.out(JSON.stringify(report, null, 2));
  else {
    for (const [g, counts] of Object.entries(report.byGroup)) {
      io.out(`  ${g.padEnd(18)} ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}`);
    }
    for (const f of report.failed.slice(0, 50)) {
      io.out(`FAIL ${f.path} [${f.group}] ${f.cls}: ${f.hops.map((h) => `${h.status}`).join(" → ")}${f.problems.length ? ` (${f.problems.join("; ")})` : ""}`);
    }
    if (report.failed.length > 50) io.out(`… ${report.failed.length - 50} more failures (see --report)`);
    if (report.temporaryAccepted) io.out(`note: ${report.temporaryAccepted} temporary redirect(s) accepted as moved (--temporary-ok; production answers 308)`);
    io.out(report.failures === 0 ? `url-parity: 0 failures among ${report.total} URLs` : `url-parity: ${report.failures} failure(s) among ${report.total} URLs`);
  }
  return report.failures === 0 ? 0 : 1;
}

export async function main(argv: readonly string[], deps: Deps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const io = deps.io ?? processIo;
  const [command, ...args] = argv;
  try {
    if (command === "inventory") return await inventoryCommand(args, { ...deps, env, io });
    if (command === "check") return await checkCommand(args, { ...deps, env, io });
    if (command === "removals") return await removalsCommand(args, { ...deps, env, io });
    io.err(USAGE);
    return 2;
  } catch (err) {
    if (err instanceof UsageError || err instanceof LaunchGuardError) {
      io.err(`url-parity: ${err.message}`);
      return 2;
    }
    io.err(`url-parity: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

const isEntry = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(`url-parity failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
