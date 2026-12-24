// The App Store Server API, for reading one purchase as Apple has it now. Optional (config.api): with it a posted
// transaction is re-read instead of taken at its word, and the daily reconcile can heal a missed notification.
// Every answer is itself signed; the caller verifies it like any other.
import { z } from "zod";
import type { AppStoreApiConfig, StoreEnvironment } from "../config";
import { storeRequest } from "../http";
import { signJwt } from "../jwt";
import { BillingProviderError } from "../../providers/types";
import { verifyAppStoreJws } from "./jws";
import { AppleRenewal, AppleTransaction, readApple } from "./map";

const HOST: Record<StoreEnvironment, string> = {
  production: "https://api.storekit.itunes.apple.com",
  sandbox: "https://api.storekit-sandbox.itunes.apple.com",
};
/** Apple accepts up to an hour. */
const JWT_SEC = 10 * 60;

const Statuses = z.object({
  data: z.array(
    z.object({
      lastTransactions: z.array(
        z.object({ status: z.number(), originalTransactionId: z.string(), signedTransactionInfo: z.string(), signedRenewalInfo: z.string().optional() }),
      ),
    }),
  ),
});
const Info = z.object({ signedTransactionInfo: z.string() });

export type AppleRead = { tx: AppleTransaction; status?: number; renewal?: AppleRenewal };

export interface AppStoreApi {
  /** The subscription's latest transaction with its status and renewal terms. */
  subscription(originalTransactionId: string, environment: StoreEnvironment): Promise<AppleRead>;
  /** One transaction (a lifetime purchase has no status). */
  transaction(transactionId: string, environment: StoreEnvironment): Promise<AppleRead>;
}

export function appStoreApi(config: AppStoreApiConfig & { bundleId: string }, clock: () => Date = () => new Date()): AppStoreApi {
  const get = async <T>(environment: StoreEnvironment, path: string, schema: z.ZodType<T>): Promise<T> => {
    const iat = Math.floor(clock().getTime() / 1000);
    const claims = { iss: config.issuerId, iat, exp: iat + JWT_SEC, aud: "appstoreconnect-v1", bid: config.bundleId };
    const jwt = signJwt("ES256", config.privateKey, claims, { kid: config.keyId });
    const body = await storeRequest("App Store Server API", `${HOST[environment]}${path}`, { headers: { authorization: `Bearer ${jwt}`, accept: "application/json" } });
    const out = schema.safeParse(body);
    if (!out.success) throw new BillingProviderError("App Store Server API: unexpected answer", "bad_response");
    return out.data;
  };
  const verified = (jws: string) => verifyAppStoreJws(jws, clock());
  return {
    async subscription(originalTransactionId, environment) {
      const { data } = await get(environment, `/inApps/v1/subscriptions/${encodeURIComponent(originalTransactionId)}`, Statuses);
      const hit = data.flatMap((g) => g.lastTransactions).find((t) => t.originalTransactionId === originalTransactionId);
      if (!hit) throw new BillingProviderError("App Store Server API: no such subscription", "not_found");
      return {
        tx: readApple(AppleTransaction, verified(hit.signedTransactionInfo)),
        status: hit.status,
        ...(hit.signedRenewalInfo ? { renewal: readApple(AppleRenewal, verified(hit.signedRenewalInfo)) } : {}),
      };
    },
    async transaction(transactionId, environment) {
      const { signedTransactionInfo } = await get(environment, `/inApps/v1/transactions/${encodeURIComponent(transactionId)}`, Info);
      return { tx: readApple(AppleTransaction, verified(signedTransactionInfo)) };
    },
  };
}
