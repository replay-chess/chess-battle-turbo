// ── Provider specifics: Polar ───────────────────────────────────────────────────────────────────────────────────────
// The ONLY provider-specific file of preflight (plan §8.1 P6, billing provider move: DESIGN.md). Registered in
// payments.ts; p06-payments.ts speaks only the PaymentsPreflightProvider interface. Read-only, behind preflight's
// guards: every request goes through ctx.http (LAUNCH_LIVE_READS=1 and the host listed in LAUNCH_ALLOWED_HOSTS, or the
// loopback fake with --fake-base); tokens go into request headers only and are never printed.
//
//   launch path (default)   POLAR_SERVER=production with APP_ENV=production, host https://api.polar.sh, the webhook
//                           endpoint https://www.playchess.tech/api/webhook/billing
//   rehearsal (--rehearsal) POLAR_SERVER=sandbox (APP_ENV not production), host https://sandbox-api.polar.sh, the
//                           rehearsal lane's endpoint https://next.playchess.tech/api/webhook/billing
//
// Live reads (GET only): the three products (/v1/products/{id}: fixed USD price, interval, trial, not archived), the
// webhook endpoints (/v1/webhooks/endpoints: the URL exists, enabled, api_version 2027-01, the 20 events) and the
// organization (/v1/organizations/: default_tax_behavior inclusive, one subscription per customer). The app token has
// none of products:read, webhooks:read, organizations:read (minimal scopes, SANDBOX-RUNBOOK §2), so these reads use the
// optional read-only token POLAR_PREFLIGHT_READ_TOKEN (exactly those three scopes). Without it each read falls back to
// a "manual" owner tick (the owner confirms the same facts in the dashboard). Account review and acceptable-use
// confirmation, and a live checkout created (not paid), are owner ticks: no API reaches them.
import { API_VERSION, PRODUCTS, WEBHOOK_EVENTS } from "../../../billing/polar-setup";
import { NotLiveError, livePart, tickPart, type Env, type PreflightContext } from "./context";
import type { PaymentsPreflightProvider } from "./payments";
import { fail, owner, pass, type Part, type TickSpec } from "./types";

export const POLAR_API_ORIGINS = { production: "https://api.polar.sh", sandbox: "https://sandbox-api.polar.sh" } as const;
export const WEBHOOK_URLS = { production: "https://www.playchess.tech/api/webhook/billing", sandbox: "https://next.playchess.tech/api/webhook/billing" } as const;
export const READ_TOKEN_ENV = "POLAR_PREFLIGHT_READ_TOKEN";
export const REHEARSAL_FLAG = "--rehearsal";

type ProductKey = keyof typeof PRODUCTS;
const PRODUCT_KEYS: readonly ProductKey[] = ["monthly", "yearly", "lifetime"];
const productEnv = (k: ProductKey) => `POLAR_PRODUCT_ID_${k.toUpperCase()}`;

const MANUAL = {
  products: { id: "P6.polar-products-manual", what: "Polar live: products monthly US$5.00/month, yearly US$50.00/year (7-day trial each) and lifetime US$200.00 one-time, fixed USD tax-inclusive prices, not archived, ids equal to POLAR_PRODUCT_ID_*" },
  webhook: { id: "P6.polar-webhook-manual", what: `Polar live: webhook endpoint ${WEBHOOK_URLS.production} enabled, format raw, API version ${API_VERSION}, the ${WEBHOOK_EVENTS.length} events of scripts/billing/polar-setup.ts` },
  organization: { id: "P6.polar-org-manual", what: "Polar live: organization default tax behavior inclusive, one active subscription per customer (allow multiple off)" },
} as const satisfies Record<string, TickSpec>;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const itemsOf = (v: unknown): Obj[] => ((obj(v)?.items as unknown[] | undefined) ?? []).map(obj).filter((x): x is Obj => x !== null);

/** Which server this run checks: the launch path is production; `--rehearsal` checks the sandbox. Pure. */
export function serverFor(argv: readonly string[]): keyof typeof POLAR_API_ORIGINS {
  return argv.includes(REHEARSAL_FLAG) ? "sandbox" : "production";
}

/** POLAR_SERVER and the app env agree with the run (the adapter fails closed on a mismatch anyway). Pure. */
export function judgeServer(env: Env, server: keyof typeof POLAR_API_ORIGINS): Part {
  const raw = env.POLAR_SERVER?.trim();
  const app = env.APP_ENV?.trim() || env.NEXT_PUBLIC_APP_ENV?.trim();
  if (!raw) return owner("server", "POLAR_SERVER is not set in this shell (set the deployment's values: production for the launch, sandbox for a rehearsal)");
  if (raw !== server) return fail("server", `POLAR_SERVER is ${raw}; this run checks ${server}${server === "sandbox" ? " (--rehearsal)" : " (the launch path; --rehearsal checks the sandbox)"}`);
  if (server === "production" && app !== "production") return fail("server", `POLAR_SERVER=production needs APP_ENV=production (app env is ${app ?? "unset"}); the adapter refuses the pair`);
  if (server === "sandbox" && app === "production") return fail("server", "a production app never uses the sandbox (POLAR_SERVER=sandbox with APP_ENV=production)");
  return pass("server", `${server}${server === "production" ? " with APP_ENV=production" : " (rehearsal)"}`);
}

/** The app's access token is present (its value is never read beyond emptiness). Pure. */
export function judgeToken(env: Env): Part {
  return env.POLAR_ACCESS_TOKEN?.trim() ? pass("access token", "POLAR_ACCESS_TOKEN set (value not printed)") : owner("access token", "POLAR_ACCESS_TOKEN is not set in this shell");
}

/** One product as GET /v1/products/{id} answers it, against the catalogue (polar-setup.ts PRODUCTS). Pure. */
export function judgeProduct(key: ProductKey, json: unknown): string[] {
  const want = PRODUCTS[key];
  const p = obj(json);
  if (!p) return [`${key}: not a product`];
  const bad: string[] = [];
  if (p.is_archived === true) bad.push(`${key}: archived`);
  if ((p.recurring_interval ?? null) !== want.interval) bad.push(`${key}: interval ${String(p.recurring_interval ?? "one-time")}, needs ${want.interval ?? "one-time"}`);
  const prices = ((p.prices as unknown[] | undefined) ?? []).map(obj).filter((x): x is Obj => x !== null && x.is_archived !== true);
  const fixed = prices.filter((x) => x.amount_type === "fixed");
  const usd = fixed.find((x) => String(x.price_currency ?? "").toLowerCase() === "usd");
  if (!usd) bad.push(`${key}: no active fixed USD price`);
  else {
    if (usd.price_amount !== want.cents) bad.push(`${key}: price ${String(usd.price_amount)} cents, needs ${want.cents}`);
    if (usd.tax_behavior !== undefined && usd.tax_behavior !== null && usd.tax_behavior !== "inclusive") bad.push(`${key}: price tax_behavior ${String(usd.tax_behavior)}, needs inclusive`);
  }
  if (prices.length !== fixed.length || fixed.length > 1) bad.push(`${key}: ${prices.length} active prices (one fixed USD price expected)`);
  const trialDays = p.trial_interval === "day" ? Number(p.trial_interval_count ?? 0) : p.trial_interval == null ? 0 : -1;
  if (trialDays !== (want.trialDays ?? 0)) bad.push(`${key}: trial ${p.trial_interval == null ? "none" : `${String(p.trial_interval_count)} ${String(p.trial_interval)}`}, needs ${want.trialDays ? `${want.trialDays} day` : "none"}`);
  return bad;
}

/** The webhook endpoint list (GET /v1/webhooks/endpoints) against the expected URL. Pure. */
export function judgeWebhook(json: unknown, url: string): Part {
  const found = itemsOf(json).filter((e) => e.url === url);
  if (found.length === 0) return fail("webhook", `no endpoint for ${url}`);
  if (found.length > 1) return fail("webhook", `${found.length} endpoints for ${url} (each event would be delivered twice)`);
  const e = found[0]!;
  const bad: string[] = [];
  if (e.enabled !== true) bad.push("disabled");
  if (e.api_version !== API_VERSION) bad.push(`api_version ${String(e.api_version)}, needs ${API_VERSION}`);
  if (e.format !== undefined && e.format !== "raw") bad.push(`format ${String(e.format)}, needs raw`);
  const events = new Set(((e.events as unknown[] | undefined) ?? []).map(String));
  const missing = WEBHOOK_EVENTS.filter((x) => !events.has(x));
  if (missing.length) bad.push(`missing events ${missing.join(", ")}`);
  return bad.length ? fail("webhook", bad.join("; ")) : pass("webhook", `${url}: enabled, ${API_VERSION}, ${WEBHOOK_EVENTS.length} events`);
}

/** The organization list (GET /v1/organizations/; an organization token sees its own). Pure. */
export function judgeOrganization(json: unknown): Part {
  const orgs = itemsOf(json);
  if (orgs.length !== 1) return fail("organization", `${orgs.length} organizations visible to the read token (one expected)`);
  const o = orgs[0]!;
  const bad: string[] = [];
  if (o.default_tax_behavior !== "inclusive") bad.push(`default_tax_behavior ${String(o.default_tax_behavior)}, needs inclusive (the prices shown include tax)`);
  if (obj(o.subscription_settings)?.allow_multiple_subscriptions !== false) bad.push("allow_multiple_subscriptions is not false (one subscription per customer)");
  return bad.length ? fail("organization", bad.join("; ")) : pass("organization", "tax inclusive, one subscription per customer");
}

function headersOf(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "polar-version": API_VERSION, accept: "application/json" };
}

/** A read with the read token, or the manual tick when the token is absent (live reads off stay `not-live`). */
async function readOrManual(ctx: PreflightContext, name: string, manual: TickSpec, fn: (token: string) => Promise<Part | Part[]>): Promise<Part[]> {
  return livePart(name, async () => {
    if (!ctx.live) throw new NotLiveError("live reads are off (the owner sets LAUNCH_LIVE_READS=1 and LAUNCH_ALLOWED_HOSTS)");
    const token = ctx.env[READ_TOKEN_ENV]?.trim();
    if (!token) {
      const t = tickPart(ctx, manual.id, manual.what);
      return t.status === "pass" ? { ...t, name } : owner(name, `manual: ${READ_TOKEN_ENV} is not set (a read-only token: products:read, webhooks:read, organizations:read); set it, or confirm by hand and add tick "${manual.id}"`);
    }
    return fn(token);
  });
}

async function liveParts(ctx: PreflightContext): Promise<Part[]> {
  const server = serverFor(ctx.argv);
  const origin = POLAR_API_ORIGINS[server];
  const parts: Part[] = [];
  parts.push(
    ...(await readOrManual(ctx, "products", MANUAL.products, async (token) => {
      const bad: string[] = [];
      for (const key of PRODUCT_KEYS) {
        const id = ctx.env[productEnv(key)]?.trim();
        if (!id) {
          bad.push(`${productEnv(key)} is not set`);
          continue;
        }
        const r = await ctx.http(`${origin}/v1/products/${encodeURIComponent(id)}`, { headers: headersOf(token), label: "Polar product" });
        if (r.status === 401 || r.status === 403) return owner("products", `the read token was refused (HTTP ${r.status}): it needs products:read`);
        if (r.status !== 200) bad.push(`${key}: HTTP ${r.status}`);
        else bad.push(...judgeProduct(key, r.json));
      }
      return bad.length ? fail("products", bad.join("; ")) : pass("products", "monthly, yearly and lifetime: price, interval, trial and tax behaviour as the catalogue");
    })),
  );
  parts.push(
    ...(await readOrManual(ctx, "webhook", MANUAL.webhook, async (token) => {
      const r = await ctx.http(`${origin}/v1/webhooks/endpoints?limit=100`, { headers: headersOf(token), label: "Polar webhook endpoints" });
      if (r.status === 401 || r.status === 403) return owner("webhook", `the read token was refused (HTTP ${r.status}): it needs webhooks:read`);
      if (r.status !== 200) return fail("webhook", `Polar answered HTTP ${r.status}`);
      return judgeWebhook(r.json, WEBHOOK_URLS[server]);
    })),
  );
  parts.push(
    ...(await readOrManual(ctx, "organization", MANUAL.organization, async (token) => {
      const r = await ctx.http(`${origin}/v1/organizations/?limit=10`, { headers: headersOf(token), label: "Polar organization" });
      if (r.status === 401 || r.status === 403) return owner("organization", `the read token was refused (HTTP ${r.status}): it needs organizations:read`);
      if (r.status !== 200) return fail("organization", `Polar answered HTTP ${r.status}`);
      return judgeOrganization(r.json);
    })),
  );
  return parts;
}

export const POLAR_PREFLIGHT: PaymentsPreflightProvider = {
  id: "polar",
  label: "Polar (production)",
  ticks: [
    {
      id: "P6.polar-account-review",
      what: "Polar: the production organization passed account review (business details, identity check, payout account; allow up to 14 days) and Polar confirmed in writing that the coaching product is within its acceptable-use policy",
    },
  ],
  manualTicks: Object.values(MANUAL),
  checkoutProof: { id: "P6.polar-live-checkout", what: "a live checkout session for each of the three products was CREATED (not paid) from the launch lane with the production token" },
  envParts: (ctx) => [judgeServer(ctx.env, serverFor(ctx.argv)), judgeToken(ctx.env)],
  liveParts,
};
