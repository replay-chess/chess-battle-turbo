// The Polar adapter's environment: the ONLY file that reads Polar env names. Pure (the env object is passed in) and
// fail-closed:
//
//   POLAR_ACCESS_TOKEN             organization access token (server only; minimal scopes, SANDBOX-RUNBOOK.md)
//   POLAR_SERVER                   "sandbox" | "production" — must match the app env: production ⇔ APP_ENV production
//   POLAR_WEBHOOK_SECRET           the webhook endpoint's secret (Standard Webhooks)
//   POLAR_WEBHOOK_SECRET_PREVIOUS  optional: the previous secret, accepted during a rotation
//   POLAR_PRODUCT_ID_MONTHLY / POLAR_PRODUCT_ID_YEARLY / POLAR_PRODUCT_ID_LIFETIME
//   POLAR_API_BASE_URL             test builds only (APP_ENV=test): the local fake (e.g. http://127.0.0.1:4010/polar);
//                                  refused (thrown) anywhere else and for any non-loopback host
//
// A token without a server, a sandbox server in production, a production server outside production, a sandbox server
// returning buyers to the production site, APP_ENV disagreeing with the Vercel deployment (polarServerProblems), or an
// override outside a test build throws BillingConfigError at first use: the routes answer 503, the webhook refuses
// deliveries.
import { BillingConfigError } from "../types";

type Env = Readonly<Record<string, string | undefined>>;

export const POLAR_API_HOSTS = {
  production: "https://api.polar.sh",
  sandbox: "https://sandbox-api.polar.sh",
} as const;

export type PolarServer = keyof typeof POLAR_API_HOSTS;

export type PolarConfig = {
  server: PolarServer;
  /** The API origin + optional path prefix, no trailing slash (requests go to `${baseUrl}/v1/...`). */
  baseUrl: string;
  /** True when baseUrl is the test override (the local fake). */
  overridden: boolean;
  accessToken: string;
  webhookSecrets: string[];
  products: { monthly: string | null; yearly: string | null; lifetime: string | null };
};

function appEnvOf(env: Env): string | undefined {
  return env.APP_ENV?.trim() || env.NEXT_PUBLIC_APP_ENV?.trim() || undefined;
}

export function isProductionApp(env: Env): boolean {
  return env.APP_ENV?.trim() === "production" || env.NEXT_PUBLIC_APP_ENV?.trim() === "production";
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** The test-build override, or null. Throws outside APP_ENV=test or for a non-loopback / non-http URL. */
export function polarBaseOverride(env: Env): string | null {
  const raw = env.POLAR_API_BASE_URL?.trim();
  if (!raw) return null;
  if (isProductionApp(env) || appEnvOf(env) !== "test") {
    throw new BillingConfigError(`POLAR_API_BASE_URL is only allowed in a test build (app env "${appEnvOf(env) ?? "unset"}")`);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BillingConfigError("POLAR_API_BASE_URL is not a URL");
  }
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) throw new BillingConfigError("POLAR_API_BASE_URL must be a loopback http URL");
  if (url.username || url.password || url.search || url.hash) throw new BillingConfigError("POLAR_API_BASE_URL must be a plain origin + path");
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/**
 * The production site's hosts: a sandbox server must never take payments there. A constant, not the deployment's own
 * URL (fix-r22 B: on dev that URL is the dev site), and written out, not derived (fix-r32): www.playchess.tech is the
 * site (lib/public-origin PRODUCTION_ORIGIN), playchess.tech redirects to it by an app rule, and shatranj.tech and
 * www.shatranj.tech redirect (308) to it, so a buyer sent to any of the four lands on production.
 */
export const PRODUCTION_HOSTS: ReadonlySet<string> = new Set(["www.playchess.tech", "playchess.tech", "shatranj.tech", "www.shatranj.tech"]);

function hostOf(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  try {
    // VERCEL_PROJECT_PRODUCTION_URL is a bare host ("www.example.com"); BILLING_RETURN_ORIGIN is a URL.
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Every reason this environment's server setting is unsafe (empty when it is safe). Pure, so the launch preflight can
 * judge a deployment's env (read from the hosting project) with the same rule the app applies at first use.
 *
 * Security review L2: APP_ENV alone is not trusted. Vercel's own signal (`VERCEL_ENV`, set by the platform, not the
 * owner) and the production domain back it up:
 *   - APP_ENV production on a Vercel deployment that is not `production` (a preview of the prod project) is refused;
 *   - a Vercel `production` deployment that serves the production domain (`VERCEL_PROJECT_PRODUCTION_URL`) or returns
 *     buyers to it (`BILLING_RETURN_ORIGIN`) must be APP_ENV production. VERCEL_ENV=production alone is not enough:
 *     the dev project's production branch is `dev`, so the dev deployment is a Vercel `production` one too;
 *   - POLAR_SERVER=sandbox is refused whenever buyers return to the production domain (a test card must never grant
 *     access on the real site), whatever APP_ENV says.
 */
export function polarServerProblems(env: Env): string[] {
  const problems: string[] = [];
  const raw = env.POLAR_SERVER?.trim();
  if (raw !== "sandbox" && raw !== "production") problems.push('POLAR_SERVER must be "sandbox" or "production"');
  const prod = isProductionApp(env);
  const vercelEnv = env.VERCEL_ENV?.trim() || null;
  const returnHost = hostOf(env.BILLING_RETURN_ORIGIN);
  const returnsToProduction = returnHost !== null && PRODUCTION_HOSTS.has(returnHost);
  const servesProduction = returnsToProduction || PRODUCTION_HOSTS.has(hostOf(env.VERCEL_PROJECT_PRODUCTION_URL) ?? "");
  if (prod && vercelEnv !== null && vercelEnv !== "production") problems.push(`APP_ENV is production on a Vercel "${vercelEnv}" deployment`);
  if (!prod && vercelEnv === "production" && servesProduction) problems.push("the production deployment must set APP_ENV=production");
  if (raw === "sandbox" && returnsToProduction) problems.push("POLAR_SERVER=sandbox is refused when BILLING_RETURN_ORIGIN is the production site");
  if (prod && raw === "sandbox") problems.push("a production app must use POLAR_SERVER=production");
  if (!prod && raw === "production") problems.push("only a production app may use POLAR_SERVER=production");
  return problems;
}

/** The server this environment must use; throws on a missing or mismatched POLAR_SERVER (polarServerProblems). */
export function polarServer(env: Env): PolarServer {
  const problems = polarServerProblems(env);
  if (problems.length > 0) throw new BillingConfigError(problems[0]!);
  return env.POLAR_SERVER!.trim() as PolarServer;
}

function id(env: Env, name: string): string | null {
  const v = env[name]?.trim();
  return v ? v : null;
}

/** The catalogue's Polar product ids (never throws). */
export function polarProductIds(env: Env): PolarConfig["products"] {
  return { monthly: id(env, "POLAR_PRODUCT_ID_MONTHLY"), yearly: id(env, "POLAR_PRODUCT_ID_YEARLY"), lifetime: id(env, "POLAR_PRODUCT_ID_LIFETIME") };
}

/** The webhook secrets to accept (current first); empty when none is set. */
export function polarWebhookSecrets(env: Env): string[] {
  return [env.POLAR_WEBHOOK_SECRET?.trim(), env.POLAR_WEBHOOK_SECRET_PREVIOUS?.trim()].filter((s): s is string => !!s);
}

/**
 * The validated config, or null when billing is not configured here (no access token). Throws BillingConfigError on an
 * unsafe combination. The webhook route needs only the secrets and the server check, so a deployment may verify
 * webhooks before its token is set.
 */
export function polarConfig(env: Env): PolarConfig | null {
  const accessToken = env.POLAR_ACCESS_TOKEN?.trim();
  const override = polarBaseOverride(env);
  if (!accessToken) return null;
  const server = polarServer(env);
  return {
    server,
    baseUrl: override ?? POLAR_API_HOSTS[server],
    overridden: override !== null,
    accessToken,
    webhookSecrets: polarWebhookSecrets(env),
    products: polarProductIds(env),
  };
}
