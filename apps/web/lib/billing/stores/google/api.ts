// The Play Developer API (androidpublisher v3) with a service account: read a purchase, acknowledge it. A purchase token
// is a secret of the buyer's device: it goes into the request path and nowhere else (never an error, never a log).
import type { ServiceAccount } from "../config";
import { storeRequest } from "../http";
import { signJwt } from "../jwt";
import { BillingProviderError } from "../../providers/types";
import { PlayProductPurchase, PlaySubscriptionPurchase } from "./map";

const BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const NAME = "Play Developer API";

export interface GooglePlayApi {
  subscription(purchaseToken: string): Promise<PlaySubscriptionPurchase>;
  product(productId: string, purchaseToken: string): Promise<PlayProductPurchase>;
  /** Google refunds a purchase nobody acknowledged within three days. Repeating it is harmless. */
  acknowledge(kind: "subscription" | "product", productId: string, purchaseToken: string): Promise<void>;
}

/** Access tokens by service account, per process (an hour long; renewed a minute early). */
const accessTokens = new Map<string, { token: string; until: number }>();

async function accessToken(account: ServiceAccount, now: Date): Promise<string> {
  const cached = accessTokens.get(account.clientEmail);
  if (cached && cached.until > now.getTime()) return cached.token;
  const iat = Math.floor(now.getTime() / 1000);
  const assertion = signJwt("RS256", account.privateKey, { iss: account.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 });
  const body = (await storeRequest("Google sign-in", TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
  })) as { access_token?: unknown; expires_in?: unknown } | null;
  if (typeof body?.access_token !== "string") throw new BillingProviderError("Google sign-in: no access token", "bad_response");
  const ttlSec = typeof body.expires_in === "number" ? body.expires_in : 0;
  accessTokens.set(account.clientEmail, { token: body.access_token, until: now.getTime() + Math.max(0, ttlSec - 60) * 1000 });
  return body.access_token;
}

export function googlePlayApi(config: { packageName: string; serviceAccount: ServiceAccount }, clock: () => Date = () => new Date()): GooglePlayApi {
  const root = `${BASE}/${encodeURIComponent(config.packageName)}/purchases`;
  const call = async (path: string, post = false): Promise<unknown> => {
    const headers = { authorization: `Bearer ${await accessToken(config.serviceAccount, clock())}`, accept: "application/json" };
    try {
      return await storeRequest(NAME, `${root}/${path}`, post ? { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{}" } : { headers });
    } catch (err) {
      // A token Google no longer takes: the next call signs in again.
      if (err instanceof BillingProviderError && err.status === 401) accessTokens.delete(config.serviceAccount.clientEmail);
      throw err;
    }
  };
  const read = <T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, body: unknown): T => {
    const out = schema.safeParse(body);
    if (!out.success) throw new BillingProviderError(`${NAME}: unexpected answer`, "bad_response");
    return out.data;
  };
  const enc = encodeURIComponent;
  return {
    subscription: async (token) => read(PlaySubscriptionPurchase, await call(`subscriptionsv2/tokens/${enc(token)}`)),
    product: async (productId, token) => read(PlayProductPurchase, await call(`products/${enc(productId)}/tokens/${enc(token)}`)),
    async acknowledge(kind, productId, token) {
      await call(`${kind === "subscription" ? "subscriptions" : "products"}/${enc(productId)}/tokens/${enc(token)}:acknowledge`, true);
    },
  };
}
