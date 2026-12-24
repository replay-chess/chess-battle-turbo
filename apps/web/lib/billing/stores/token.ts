// The member's store token with the server's own secret (facts.ts storeTokenOf is the pure part). Server only.
import { HASH_PEPPER_MIN_LENGTH } from "../trial-ledger";
import { storePurchasesOn, type StoreEnv } from "./config";
import { storeTokenOf } from "./facts";

/** The secret behind the store tokens (HASH_PEPPER, shared with the trial ledger and like it never rotated), or null. */
export function storePepper(env: StoreEnv = process.env): string | null {
  const v = env.HASH_PEPPER;
  return v && v.length >= HASH_PEPPER_MIN_LENGTH ? v : null;
}

/** `/api/me` user.storeToken: only while store purchases are on (an app without one sells nothing). */
export function storeTokenFor(userRef: string, env: StoreEnv = process.env): string | null {
  const pepper = storePurchasesOn(env) ? storePepper(env) : null;
  return pepper ? storeTokenOf(userRef, pepper) : null;
}
