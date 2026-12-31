/**
 * Creates or checks the Polar SANDBOX catalogue, webhook endpoint and organization settings for Replay Chess.
 * Dry run by default (reads only); `--apply` writes. Prints ids and decisions only — never a token or a secret.
 *
 *   cd apps/web
 *   (set -a; . <file with POLAR_SETUP_TOKEN>; set +a; pnpm exec tsx scripts/billing/polar-setup.ts [--apply]
 *      [--webhook-url https://<host>/api/webhook/billing --secret-out <file>] [--org-settings])
 *
 * Safety: the API host is allow-listed to https://sandbox-api.polar.sh (POLAR_SETUP_HOST may only name that host);
 * the production API host is refused outright, whatever the flags. The token comes from POLAR_SETUP_TOKEN (a setup
 * token with products/webhooks/organizations scopes; never the app's token) and is only ever sent as a header.
 *
 * Products (one USD price, tax-inclusive, matched by metadata `replaychess_product` = monthly | yearly | lifetime, so a
 * re-run never duplicates): monthly US$5.00 every month with a 7-day trial; yearly US$50.00 every year with a 7-day
 * trial; lifetime US$200.00 one-time. A product whose price or interval differs is REPORTED, never changed (a Polar
 * price change creates a new price and grandfathers subscribers: an owner decision).
 * Webhook endpoint (`--webhook-url`): format raw, API version 2027-01, the event list below; created once per URL; its
 * generated secret is written to `--secret-out` (mode 600, also over an existing file: writeSecretFile), never printed.
 * Organization settings (`--org-settings`): one active subscription per customer, proration `invoice`, benefit
 * revocation grace 7 days (matches PAST_DUE_GRACE_DAYS), prevent trial abuse on, default tax behaviour inclusive,
 * portal plan changes off (the app owns plan switches), every customer email on.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BILLING_PLANS, LIFETIME_PRODUCT } from "../../lib/billing/plans";

export const SANDBOX_HOST = "https://sandbox-api.polar.sh";
export const PRODUCTION_HOST = "https://api.polar.sh";
export const API_VERSION = "2027-01";
export const WEBHOOK_EVENTS = [
  "subscription.created", "subscription.updated", "subscription.active", "subscription.canceled", "subscription.uncanceled",
  "subscription.cycled", "subscription.revoked", "subscription.past_due", "subscription.paused", "subscription.resumed",
  "order.created", "order.updated", "order.paid", "order.refunded",
  "refund.created", "refund.updated", "dispute.created", "dispute.updated",
  "checkout.updated", "checkout.expired",
] as const;

type Key = "monthly" | "yearly" | "lifetime";
export const PRODUCTS: Record<Key, { name: string; description: string; cents: number; interval: "month" | "year" | null; trialDays: number | null }> = {
  monthly: { name: BILLING_PLANS.monthly.productName, description: BILLING_PLANS.monthly.productDescription, cents: BILLING_PLANS.monthly.priceCents, interval: "month", trialDays: 7 },
  yearly: { name: BILLING_PLANS.yearly.productName, description: BILLING_PLANS.yearly.productDescription, cents: BILLING_PLANS.yearly.priceCents, interval: "year", trialDays: 7 },
  lifetime: { name: LIFETIME_PRODUCT.productName, description: LIFETIME_PRODUCT.productDescription, cents: LIFETIME_PRODUCT.priceCents, interval: null, trialDays: null },
};

/** The host every request goes to; throws for anything but the sandbox API. */
export function allowedHost(raw: string | undefined): string {
  const host = (raw?.trim() || SANDBOX_HOST).replace(/\/+$/, "");
  if (host === PRODUCTION_HOST || /(^|\/\/)api\.polar\.sh/.test(host)) throw new Error("refusing the production Polar API host");
  if (host !== SANDBOX_HOST) throw new Error(`refusing host ${host}: only ${SANDBOX_HOST} is allowed`);
  return host;
}

export function productBody(key: Key) {
  const p = PRODUCTS[key];
  return {
    name: p.name,
    description: p.description,
    recurring_interval: p.interval,
    ...(p.interval ? { recurring_interval_count: 1 } : {}),
    ...(p.trialDays ? { trial_interval: "day", trial_interval_count: p.trialDays } : {}),
    prices: [{ amount_type: "fixed", price_amount: p.cents, price_currency: "usd", tax_behavior: "inclusive" }],
    metadata: { replaychess_product: key },
  };
}

type Obj = Record<string, unknown>;

/**
 * The organization settings `--org-settings` applies, and preflight P6 (scripts/launch/lib/preflight/payments-polar.ts)
 * reads back from the production organization (security review L8): one active subscription per customer, trial-abuse
 * prevention on, proration `invoice`, benefit revocation grace 7 days (PAST_DUE_GRACE_DAYS), tax-inclusive prices, and
 * the portal's plan change and pause off (the app owns both).
 */
export const ORG_SETTINGS = {
  defaultTaxBehavior: "inclusive",
  subscription: { allow_multiple_subscriptions: false, prevent_trial_abuse: true, proration_behavior: "invoice", benefit_revocation_grace_period: 7 },
  portalSubscription: { update_plan: false, pause: false },
} as const;

/** The PATCH /v1/organizations/{id} body: ORG_SETTINGS over the organization's current settings, every customer email on. */
export function orgSettingsPatch(org: Obj): Obj {
  const portal = { ...((org.customer_portal_settings as Obj | undefined) ?? {}) };
  return {
    default_tax_behavior: ORG_SETTINGS.defaultTaxBehavior,
    subscription_settings: { ...((org.subscription_settings as Obj | undefined) ?? {}), ...ORG_SETTINGS.subscription },
    customer_portal_settings: { ...portal, subscription: { ...((portal.subscription as Obj | undefined) ?? {}), ...ORG_SETTINGS.portalSubscription } },
    customer_email_settings: Object.fromEntries(Object.keys((org.customer_email_settings as Obj | undefined) ?? {}).map((k) => [k, true])),
  };
}

/**
 * Writes the webhook secret to `out`, readable by the owner only (security review L7: `writeFileSync`'s `mode` applies
 * only when it creates the file, so an existing world-readable file kept its permissions). A new file in the same
 * directory, created exclusively with mode 600, replaces `out` by rename: the secret is never in a wider file, even
 * for a moment, and a symlink at `out` is replaced, not followed.
 */
export function writeSecretFile(out: string, secret: string): void {
  const tmp = path.join(path.dirname(path.resolve(out)), `.${path.basename(out)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, `POLAR_WEBHOOK_SECRET=${secret}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, out);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const host = allowedHost(process.env.POLAR_SETUP_HOST);
  const token = process.env.POLAR_SETUP_TOKEN?.trim();
  if (!token) throw new Error("POLAR_SETUP_TOKEN is not set");

  async function call(method: string, path: string, body?: unknown): Promise<Obj> {
    const res = await fetch(`${host}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "polar-version": API_VERSION, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
    });
    if (!res.ok) {
      let name = "";
      try {
        name = String(((await res.json()) as Obj).error ?? "");
      } catch {
        /* no body */
      }
      throw new Error(`${method} ${path.split("?")[0]} → ${res.status} ${name}`.trim());
    }
    return res.status === 204 ? {} : ((await res.json()) as Obj);
  }

  console.log(`mode: ${apply ? "APPLY" : "dry run"} · host: sandbox`);
  const ids: Partial<Record<Key, string>> = {};
  for (const key of ["monthly", "yearly", "lifetime"] as Key[]) {
    const list = await call("GET", `/v1/products/?limit=100&is_archived=false&metadata[replaychess_product]=${key}`);
    const found = (list.items as Obj[] | undefined)?.[0];
    const want = PRODUCTS[key];
    if (found) {
      const price = ((found.prices as Obj[] | undefined) ?? []).find((pr) => pr.amount_type === "fixed" && pr.is_archived !== true);
      const okPrice = price?.price_amount === want.cents && String(price?.price_currency).toLowerCase() === "usd";
      const okInterval = (found.recurring_interval ?? null) === want.interval;
      console.log(`${key}: exists ${found.id}${okPrice && okInterval ? "" : " — MISMATCH (price or interval differs; not changed)"}`);
      ids[key] = String(found.id);
    } else if (apply) {
      const created = await call("POST", "/v1/products/", productBody(key));
      console.log(`${key}: created ${created.id}`);
      ids[key] = String(created.id);
    } else {
      console.log(`${key}: would create (${want.cents} cents, ${want.interval ?? "one-time"}${want.trialDays ? `, ${want.trialDays}-day trial` : ""})`);
    }
  }

  const webhookUrl = opt("--webhook-url");
  if (webhookUrl) {
    const url = new URL(webhookUrl);
    if (url.protocol !== "https:" || url.pathname !== "/api/webhook/billing") throw new Error("--webhook-url must be https://<host>/api/webhook/billing");
    const list = await call("GET", "/v1/webhooks/endpoints?limit=100");
    const found = (list.items as Obj[] | undefined)?.find((e) => e.url === url.toString());
    if (found) {
      const events = new Set((found.events as string[] | undefined) ?? []);
      const missing = WEBHOOK_EVENTS.filter((e) => !events.has(e));
      console.log(`webhook: exists ${found.id} · api_version ${found.api_version} · enabled ${found.enabled}${missing.length ? ` · MISSING ${missing.join(",")}` : ""}`);
      if (apply && (missing.length || found.api_version !== API_VERSION)) {
        await call("PATCH", `/v1/webhooks/endpoints/${found.id}`, { events: [...WEBHOOK_EVENTS], api_version: API_VERSION });
        console.log("webhook: events/api_version updated");
      }
    } else if (apply) {
      const out = opt("--secret-out");
      if (!out) throw new Error("--secret-out <file> is required to create the endpoint (its secret is written there, never printed)");
      const created = await call("POST", "/v1/webhooks/endpoints", { url: url.toString(), format: "raw", events: [...WEBHOOK_EVENTS], api_version: API_VERSION, name: "replay-chess billing" });
      writeSecretFile(out, String(created.secret ?? ""));
      console.log(`webhook: created ${created.id} · secret written to the --secret-out file`);
    } else {
      console.log(`webhook: would create for ${url.host}${url.pathname} (${WEBHOOK_EVENTS.length} events, ${API_VERSION})`);
    }
  }

  if (args.includes("--org-settings")) {
    const orgs = await call("GET", "/v1/organizations/?limit=10");
    const org = (orgs.items as Obj[] | undefined)?.[0];
    if (!org) throw new Error("no organization visible to the token");
    const patch = orgSettingsPatch(org);
    console.log(`organization ${org.slug}: ${apply ? "updating" : "would set"} tax inclusive, one subscription per customer, proration invoice, grace 7 d, trial-abuse prevention, portal plan changes off`);
    if (apply) await call("PATCH", `/v1/organizations/${org.id}`, patch);
  }

  console.log("product ids (not secret):");
  for (const key of ["monthly", "yearly", "lifetime"] as Key[]) console.log(`  POLAR_PRODUCT_ID_${key.toUpperCase()}=${ids[key] ?? "(not created)"}`);
}

if (process.argv[1] && /polar-setup\.ts$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "failed");
    process.exit(1);
  });
}
