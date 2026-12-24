// Sign in with Apple: ends our tokens when a member deletes their account (App Review 5.1.1(v)). Server only (it signs with
// a key). Clerk keeps no Apple token we could revoke, so the app asks Apple for a fresh authorization just before the
// deletion and sends its code (DeleteAccountBody.appleAuthorizationCode); we exchange it and revoke what we get, which
// ends the whole authorization (the member's "Sign in with Apple" list no longer names the app).
//
// A code works once, for five minutes, and only for the client it was issued to: for the native app that is the app's
// bundle id. Configuration: lib/billing/stores/config.ts appleSignInConfig; set-up: docs/runbooks/store-billing.md.
import { z } from "zod";
import type { AppleSignInConfig } from "@/lib/billing/stores/config";
import { storeRequest } from "@/lib/billing/stores/http";
import { signJwt } from "@/lib/billing/stores/jwt";
import { BillingProviderError } from "@/lib/billing/providers/types";

const ISSUER = "https://appleid.apple.com";
const SECRET_SEC = 5 * 60;
/** Waits before the second and third try of a call Apple did not answer. */
const RETRY_MS = [500, 2_000] as const;

const Tokens = z.object({ access_token: z.string().min(1).optional(), refresh_token: z.string().min(1).optional() });

export type RevokeOutcome = "revoked" | "code_refused" | "failed";

/** True when asking again may work: no answer, a timeout, 429 or 5xx. A refused request stays refused. */
function mayRetry(err: unknown): boolean {
  return err instanceof BillingProviderError && (err.kind === "timeout" || err.kind === "unavailable" || err.kind === "rate_limited");
}

/** Never throws: a deletion is not undone because Apple did not answer. The caller logs the outcome (never the code). */
export async function revokeAppleSignIn(
  authorizationCode: string,
  config: AppleSignInConfig,
  o: { now?: () => Date; wait?: (ms: number) => Promise<unknown> } = {},
): Promise<{ outcome: RevokeOutcome; reason: string | null }> {
  const now = o.now ?? (() => new Date());
  const wait = o.wait ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const post = async (path: "token" | "revoke", fields: Record<string, string>): Promise<unknown> => {
    for (let attempt = 0; ; attempt++) {
      const iat = Math.floor(now().getTime() / 1000);
      const secret = signJwt("ES256", config.privateKey, { iss: config.teamId, iat, exp: iat + SECRET_SEC, aud: ISSUER, sub: config.clientId }, { kid: config.keyId });
      try {
        return await storeRequest(`Sign in with Apple ${path}`, `${ISSUER}/auth/${path}`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ client_id: config.clientId, client_secret: secret, ...fields }).toString(),
        });
      } catch (err) {
        const pause = RETRY_MS[attempt];
        if (pause === undefined || !mayRetry(err)) throw err;
        await wait(pause);
      }
    }
  };
  const reasonOf = (err: unknown) => (err instanceof BillingProviderError ? (err.code ?? err.kind) : err instanceof Error ? err.name : "unknown");
  let tokens: z.infer<typeof Tokens>;
  try {
    tokens = Tokens.parse(await post("token", { grant_type: "authorization_code", code: authorizationCode }));
  } catch (err) {
    // invalid_grant: a used, old or foreign code. Anything else is our set-up or Apple's answer.
    return { outcome: err instanceof BillingProviderError && err.code === "invalid_grant" ? "code_refused" : "failed", reason: reasonOf(err) };
  }
  // Either token ends the authorization; the refresh token is the one Apple always sends for a code.
  const [token, hint] = tokens.refresh_token ? [tokens.refresh_token, "refresh_token"] : [tokens.access_token, "access_token"];
  if (!token) return { outcome: "failed", reason: "no_token" };
  try {
    await post("revoke", { token, token_type_hint: hint! });
    return { outcome: "revoked", reason: null };
  } catch (err) {
    return { outcome: "failed", reason: reasonOf(err) };
  }
}
