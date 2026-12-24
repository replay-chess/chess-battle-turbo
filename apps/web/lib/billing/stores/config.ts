// The environment of native store purchases: the ONLY file that reads these names. Pure (the env object is passed in)
// and fail-closed, like the web provider's (../providers/polar/env.ts). docs/runbooks/store-billing.md says where each
// value comes from.
//
//   BILLING_STORE_PURCHASES          "on" turns the feature on; anything else (the default) leaves web billing alone:
//                                    the four routes answer 503 not_configured and /api/me sends no storeToken
//   APP_STORE_BUNDLE_ID              the iOS app's bundle id
//   APP_STORE_APPLE_ID               the app's numeric Apple ID (production notifications carry it)
//   APP_STORE_PRODUCT_ID_MONTHLY / _YEARLY / _LIFETIME
//   APP_STORE_ISSUER_ID, APP_STORE_KEY_ID, APP_STORE_PRIVATE_KEY   optional: the App Store Server API key (all or none)
//   GOOGLE_PLAY_PACKAGE_NAME         the Android app's application id
//   GOOGLE_PLAY_PRODUCT_ID_MONTHLY / _YEARLY / _LIFETIME   "productId", or "productId:basePlanId" for a subscription
//   GOOGLE_PLAY_SERVICE_ACCOUNT      the service account's JSON key (or its base64)
//   GOOGLE_PLAY_PUBSUB_AUDIENCE, GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT   what the notification's OIDC token must say
//   IAP_SANDBOX_USER_REFS            production only: the users.referenceId of accounts whose test purchases count (App
//                                    Review buys with a sandbox account against the live server)
//   APPLE_SIGNIN_CLIENT_ID, APPLE_SIGNIN_TEAM_ID, APPLE_SIGNIN_KEY_ID, APPLE_SIGNIN_PRIVATE_KEY   token revocation when
//                                    an account with Sign in with Apple is deleted (independent of the switch)
//
// Prices appear nowhere: the store shows its own localized price, and the product ids are only names.
import { createPrivateKey } from "node:crypto";
import type { ViewPlanKey } from "@repo/contracts/http/billing.plain";
import { isProductionApp } from "../app-env";
import { BillingConfigError } from "../providers/types";

export type StoreEnv = Readonly<Record<string, string | undefined>>;
export type StoreEnvironment = "production" | "sandbox";

/** The master switch (default off). */
export function storePurchasesOn(env: StoreEnv = process.env): boolean {
  return env.BILLING_STORE_PURCHASES?.trim().toLowerCase() === "on";
}

function str(env: StoreEnv, name: string): string | null {
  const v = env[name]?.trim();
  return v ? v : null;
}

/** All of `names` or none of them; a half-set group is a configuration error that names what is missing. */
function group<N extends string>(env: StoreEnv, names: readonly N[]): Record<N, string> | null {
  const missing = names.filter((n) => !str(env, n));
  if (missing.length === names.length) return null;
  if (missing.length > 0) throw new BillingConfigError(`${missing.join(", ")} must be set too`);
  return Object.fromEntries(names.map((n) => [n, str(env, n)!])) as Record<N, string>;
}

/** A PEM private key from an env value (real newlines, "\n" escapes, or the whole PEM as base64). Checked, never echoed. */
export function privateKeyPem(value: string, name: string, curve: "P-256" | "RSA"): string {
  const text = value.includes("-----BEGIN") ? value : Buffer.from(value, "base64").toString("utf8");
  const pem = text.replace(/\\n/g, "\n").trim();
  try {
    const key = createPrivateKey(pem);
    const ok = curve === "RSA" ? key.asymmetricKeyType === "rsa" : key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
    if (!ok) throw new Error("kind");
  } catch {
    throw new BillingConfigError(`${name} is not a ${curve === "RSA" ? "RSA" : "P-256"} private key in PEM format`);
  }
  return pem;
}

/** The environments this server takes, and who may use a test purchase on the live one. */
export type EnvironmentRule = { native: StoreEnvironment; sandboxUserRefs: ReadonlySet<string> };

export function environmentRule(env: StoreEnv): EnvironmentRule {
  const refs = (str(env, "IAP_SANDBOX_USER_REFS") ?? "").split(",").map((r) => r.trim()).filter(Boolean);
  return { native: isProductionApp(env) ? "production" : "sandbox", sandboxUserRefs: new Set(refs) };
}

/**
 * Whether a purchase of `environment` may count for this member. A test purchase on the live server would be a free
 * membership for anyone with a sandbox account, so only the named accounts may use one; a live purchase on a test
 * server belongs to the live one.
 */
export function environmentAllowed(rule: EnvironmentRule, environment: StoreEnvironment, userRef: string | null): boolean {
  if (environment === rule.native) return true;
  return rule.native === "production" && userRef !== null && rule.sandboxUserRefs.has(userRef);
}

export type AppStoreApiConfig = { issuerId: string; keyId: string; privateKey: string };
export type AppStoreConfig = {
  bundleId: string;
  /** Production notifications must name it; null: not set (then production notifications are refused). */
  appleId: number | null;
  products: ReadonlyMap<string, ViewPlanKey>;
  environments: EnvironmentRule;
  api: AppStoreApiConfig | null;
};

/** The App Store settings, or null when the switch is off or the app is not configured here. */
export function appStoreConfig(env: StoreEnv = process.env): AppStoreConfig | null {
  if (!storePurchasesOn(env)) return null;
  const bundleId = str(env, "APP_STORE_BUNDLE_ID");
  if (!bundleId) return null;
  const products = new Map<string, ViewPlanKey>();
  for (const [name, key] of [
    ["APP_STORE_PRODUCT_ID_MONTHLY", "monthly"],
    ["APP_STORE_PRODUCT_ID_YEARLY", "yearly"],
    ["APP_STORE_PRODUCT_ID_LIFETIME", "lifetime"],
  ] as const) {
    const id = str(env, name);
    if (!id) continue;
    if (products.has(id)) throw new BillingConfigError(`${name} repeats another plan's product id`);
    products.set(id, key);
  }
  if (products.size === 0) throw new BillingConfigError("no APP_STORE_PRODUCT_ID_* is set");
  const rawAppleId = str(env, "APP_STORE_APPLE_ID");
  if (rawAppleId !== null && !/^\d{5,15}$/.test(rawAppleId)) throw new BillingConfigError("APP_STORE_APPLE_ID must be the app's numeric Apple ID");
  const api = group(env, ["APP_STORE_ISSUER_ID", "APP_STORE_KEY_ID", "APP_STORE_PRIVATE_KEY"]);
  return {
    bundleId,
    appleId: rawAppleId === null ? null : Number(rawAppleId),
    products,
    environments: environmentRule(env),
    api: api && {
      issuerId: api.APP_STORE_ISSUER_ID,
      keyId: api.APP_STORE_KEY_ID,
      privateKey: privateKeyPem(api.APP_STORE_PRIVATE_KEY, "APP_STORE_PRIVATE_KEY", "P-256"),
    },
  };
}

export type GooglePlayProduct = { planKey: ViewPlanKey; productId: string; basePlanId: string | null };
export type ServiceAccount = { clientEmail: string; privateKey: string };
export type GooglePlayConfig = {
  packageName: string;
  products: readonly GooglePlayProduct[];
  serviceAccount: ServiceAccount;
  environments: EnvironmentRule;
  /** null: the notification endpoint is not configured (503). */
  pubsub: { audience: string; serviceAccountEmail: string } | null;
};

function serviceAccountOf(raw: string): ServiceAccount {
  let parsed: { client_email?: unknown; private_key?: unknown };
  try {
    parsed = JSON.parse(raw.trimStart().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8")) as typeof parsed;
  } catch {
    throw new BillingConfigError("GOOGLE_PLAY_SERVICE_ACCOUNT is not a service account JSON key");
  }
  if (typeof parsed.client_email !== "string" || typeof parsed.private_key !== "string") {
    throw new BillingConfigError("GOOGLE_PLAY_SERVICE_ACCOUNT has no client_email or private_key");
  }
  return { clientEmail: parsed.client_email, privateKey: privateKeyPem(parsed.private_key, "GOOGLE_PLAY_SERVICE_ACCOUNT", "RSA") };
}

/** The Google Play settings, or null when the switch is off or the app is not configured here. */
export function googlePlayConfig(env: StoreEnv = process.env): GooglePlayConfig | null {
  if (!storePurchasesOn(env)) return null;
  const base = group(env, ["GOOGLE_PLAY_PACKAGE_NAME", "GOOGLE_PLAY_SERVICE_ACCOUNT"]);
  if (!base) return null;
  const products: GooglePlayProduct[] = [];
  for (const [name, planKey] of [
    ["GOOGLE_PLAY_PRODUCT_ID_MONTHLY", "monthly"],
    ["GOOGLE_PLAY_PRODUCT_ID_YEARLY", "yearly"],
    ["GOOGLE_PLAY_PRODUCT_ID_LIFETIME", "lifetime"],
  ] as const) {
    const raw = str(env, name);
    if (!raw) continue;
    const [productId, basePlanId, ...rest] = raw.split(":");
    if (!productId || rest.length > 0 || (basePlanId !== undefined && !basePlanId)) throw new BillingConfigError(`${name} must be "productId" or "productId:basePlanId"`);
    if (planKey === "lifetime" && basePlanId) throw new BillingConfigError(`${name} is a one-time product: it has no base plan`);
    products.push({ planKey, productId, basePlanId: basePlanId ?? null });
  }
  if (products.length === 0) throw new BillingConfigError("no GOOGLE_PLAY_PRODUCT_ID_* is set");
  for (const p of products) {
    // Two plans of one product are told apart by the base plan, so both must name theirs.
    if (products.some((o) => o !== p && o.productId === p.productId && (o.basePlanId === null || o.basePlanId === p.basePlanId))) {
      throw new BillingConfigError(`GOOGLE_PLAY_PRODUCT_ID_*: ${p.planKey} shares its product with another plan and needs its own base plan`);
    }
  }
  const pubsub = group(env, ["GOOGLE_PLAY_PUBSUB_AUDIENCE", "GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT"]);
  return {
    packageName: base.GOOGLE_PLAY_PACKAGE_NAME,
    products,
    serviceAccount: serviceAccountOf(base.GOOGLE_PLAY_SERVICE_ACCOUNT),
    environments: environmentRule(env),
    pubsub: pubsub && { audience: pubsub.GOOGLE_PLAY_PUBSUB_AUDIENCE, serviceAccountEmail: pubsub.GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT },
  };
}

/** The plan a Play product (and, for a subscription, its base plan) sells, or null for a product we do not sell. */
export function playPlanOf(config: Pick<GooglePlayConfig, "products">, productId: string, basePlanId: string | null): ViewPlanKey | null {
  const hit = config.products.find((p) => p.productId === productId && (p.basePlanId === null || p.basePlanId === basePlanId));
  return hit?.planKey ?? null;
}

export type AppleSignInConfig = { clientId: string; teamId: string; keyId: string; privateKey: string };

/** Sign in with Apple's server credentials (not behind the store switch: account deletion needs them with it off). */
export function appleSignInConfig(env: StoreEnv = process.env): AppleSignInConfig | null {
  const g = group(env, ["APPLE_SIGNIN_CLIENT_ID", "APPLE_SIGNIN_TEAM_ID", "APPLE_SIGNIN_KEY_ID", "APPLE_SIGNIN_PRIVATE_KEY"]);
  return g && {
    clientId: g.APPLE_SIGNIN_CLIENT_ID,
    teamId: g.APPLE_SIGNIN_TEAM_ID,
    keyId: g.APPLE_SIGNIN_KEY_ID,
    privateKey: privateKeyPem(g.APPLE_SIGNIN_PRIVATE_KEY, "APPLE_SIGNIN_PRIVATE_KEY", "P-256"),
  };
}

/** Every configuration problem with the switch on (for the launch checks); empty when it is off or complete. */
export function storeBillingProblems(env: StoreEnv = process.env): string[] {
  if (!storePurchasesOn(env)) return [];
  const problems: string[] = [];
  const attempt = <T>(label: string, read: () => T | null): T | null => {
    try {
      const v = read();
      if (!v) problems.push(`${label} is not configured`);
      return v;
    } catch (err) {
      problems.push(`${label}: ${err instanceof BillingConfigError ? err.message : "unreadable"}`);
      return null;
    }
  };
  const apple = attempt("App Store", () => appStoreConfig(env));
  if (apple && apple.appleId === null && apple.environments.native === "production") problems.push("App Store: APP_STORE_APPLE_ID is needed for production notifications");
  const google = attempt("Google Play", () => googlePlayConfig(env));
  if (google && !google.pubsub) problems.push("Google Play: GOOGLE_PLAY_PUBSUB_AUDIENCE and GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT are needed for notifications");
  if (google && !str(env, "ACCOUNT_DATA_KEYS")) problems.push("ACCOUNT_DATA_KEYS is needed to keep Google Play purchase tokens sealed");
  if ((str(env, "HASH_PEPPER")?.length ?? 0) < 32) problems.push("HASH_PEPPER (32 characters or more) is needed for the store account token");
  return problems;
}
