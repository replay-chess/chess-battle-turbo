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
// A token without a server, a sandbox server in production, a production server outside production, or an override
// outside a test build throws BillingConfigError at first use: the routes answer 503, the webhook refuses deliveries.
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

/** The server this environment must use; throws on a missing or mismatched POLAR_SERVER. */
export function polarServer(env: Env): PolarServer {
  const raw = env.POLAR_SERVER?.trim();
  if (raw !== "sandbox" && raw !== "production") throw new BillingConfigError('POLAR_SERVER must be "sandbox" or "production"');
  const prod = isProductionApp(env);
  if (prod && raw !== "production") throw new BillingConfigError("a production app must use POLAR_SERVER=production");
  if (!prod && raw === "production") throw new BillingConfigError("only a production app may use POLAR_SERVER=production");
  return raw;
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
