// Username rules and the generator (phase-10 plan §8.6, D10). Pure: the database checks (`taken` by another user,
// an old handle held for 90 days, the caller's cooldown) come in as facts or as an injected `isFree(key)` lookup, so
// the availability route (WP5), the Clerk `user.created` hook and backfill B8 (scripts/backfill/usernames.ts) share one
// implementation. The format and its messages are CT/http/profile.rules.ts (zod-free, shared with the forms).
import { createHash } from "node:crypto";
import {
  USERNAME_COOLDOWN_DAYS,
  USERNAME_HISTORY_DAYS,
  USERNAME_KEY_RE,
  USERNAME_MAX,
  USERNAME_MIN,
  USERNAME_RE,
  usernameKeyOf,
  type UsernameAvailabilityReason,
} from "@repo/contracts/http/profile.rules";
import { containsBlockedWord } from "./blocked-words";
import { isReservedKey } from "./reserved";

const DAY_MS = 86_400_000;
/** The generated slug part is at most this long, so `slug_xxxx` (+ a `_9` collision suffix) fits 20 characters. */
export const SLUG_MAX = 14;
/** Base32 (RFC 4648, lower case): the alphabet of the 4-character suffix derived from `users.code`. */
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** The static checks, in the plan's order: `invalid` (regex) → `reserved` (list, prefix or a blocked word). */
export function staticUsernameProblem(username: string): "invalid" | "reserved" | null {
  if (!USERNAME_RE.test(username)) return "invalid";
  const key = usernameKeyOf(username);
  if (isReservedKey(key) || containsBlockedWord(key)) return "reserved";
  return null;
}

export interface AvailabilityFacts {
  /** The handle as typed (after `normaliseUsernameInput`). */
  username: string;
  /** Another user holds `usernameKey` = lower(username). */
  takenByOther: boolean;
  /** `username_history.oldKey` = lower(username) for another user, changed at this time (any age; checked here). */
  historyOfOtherAt: Date | null;
  /** The caller's own `usernameChangedAt` (null: never changed, the first change has no cooldown). */
  callerChangedAt: Date | null;
  /** The caller's current key (re-typing your own handle with different casing is allowed and not `taken`). */
  callerKey: string | null;
  now: Date;
}

export type Availability =
  | { available: true; key: string }
  | { available: false; key: string; reason: UsernameAvailabilityReason; nextChangeAt?: Date };

/** §8.6 availability: `invalid` → `reserved` → `taken` (another user, or another user's handle < 90 days old) → `cooldown`. */
export function decideAvailability(f: AvailabilityFacts): Availability {
  const key = usernameKeyOf(f.username);
  const problem = staticUsernameProblem(f.username);
  if (problem) return { available: false, key, reason: problem };
  const own = f.callerKey !== null && f.callerKey === key;
  if (!own) {
    if (f.takenByOther) return { available: false, key, reason: "taken" };
    if (f.historyOfOtherAt && f.now.getTime() - f.historyOfOtherAt.getTime() < USERNAME_HISTORY_DAYS * DAY_MS) {
      return { available: false, key, reason: "taken" };
    }
  }
  if (f.callerChangedAt) {
    const next = new Date(f.callerChangedAt.getTime() + USERNAME_COOLDOWN_DAYS * DAY_MS);
    if (next.getTime() > f.now.getTime()) return { available: false, key, reason: "cooldown", nextChangeAt: next };
  }
  return { available: true, key };
}

/** Fits `base` + `suffix` into 20 characters by trimming the base (never below 1 character). */
function withSuffix(base: string, suffix: string): string {
  return base.slice(0, Math.max(1, USERNAME_MAX - suffix.length)) + suffix;
}

/**
 * §8.6 suggestions when a handle is taken: `{u}_{n}` for n = 2..9, then `{u}{yy}` (two-digit year), each fitted to
 * 20 characters and valid; the caller filters them by `isFree`.
 */
export function usernameSuggestions(username: string, now: Date): string[] {
  const out: string[] = [];
  for (let n = 2; n <= 9; n++) out.push(withSuffix(username, `_${n}`));
  out.push(withSuffix(username, String(now.getUTCFullYear() % 100).padStart(2, "0")));
  return out.filter((s) => staticUsernameProblem(s) === null);
}

/**
 * `slug(name)`: NFKD, combining marks stripped, lower case, every run of characters outside `[a-z0-9]` → `_`, edges
 * trimmed, at most SLUG_MAX characters, padded with `player` when shorter than 3, never starting with `_`.
 */
export function slugForUsername(name: string): string {
  let s = name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/_+$/g, "");
  if (s.length < USERNAME_MIN) s = (s ? `${s}_player` : "player").slice(0, SLUG_MAX).replace(/_+$/g, "");
  return s;
}

/** The name's slug, or `player` when the slug would make a reserved or blocked handle (`Admin` → `player_xxxx`). */
function safeSlug(name: string, code: string): string {
  const slug = slugForUsername(name);
  return staticUsernameProblem(`${slug}_${codeSuffix(code)}`) === null ? slug : "player";
}

/** Four base32 characters from `users.code` (its own letters and digits first, then a hash of it): stable per user. */
export function codeSuffix(code: string): string {
  const own = code.toLowerCase().replace(/[^a-z2-7]/g, "");
  if (own.length >= 4) return own.slice(0, 4);
  const digest = createHash("sha256").update(code).digest();
  let hashed = "";
  for (let i = 0; hashed.length < 4; i++) hashed += BASE32[digest[i]! % 32];
  return (own + hashed).slice(0, 4);
}

export interface GeneratorInput {
  /** Linked Chess.com / Lichess handles, best first (display casing). */
  handles: readonly string[];
  /** Clerk first + last name or `users.name`. */
  name: string;
  /** `users.code`. */
  code: string;
}

/**
 * The candidates in the generator's order (§8.6): each valid handle (kept in its display casing), then
 * `slug(name)_xxxx`, then that base with `_2` … `_9`. Every candidate passes `staticUsernameProblem`.
 */
export function usernameCandidates(input: GeneratorInput): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (c: string) => {
    const key = usernameKeyOf(c);
    if (!seen.has(key) && staticUsernameProblem(c) === null) {
      seen.add(key);
      out.push(c);
    }
  };
  for (const h of input.handles) push(h.trim());
  const base = `${safeSlug(input.name, input.code)}_${codeSuffix(input.code)}`;
  push(base);
  for (let n = 2; n <= 9; n++) push(withSuffix(base, `_${n}`));
  return out;
}

/**
 * The first free candidate (`isFree(key)` answers for one lower-case key: no user holds it and no other user's
 * history row of the last 90 days does). After the nine generated forms it widens the suffix with more hash
 * characters, so it always returns a handle unless `maxTries` keys were all taken.
 */
export async function generateUsername(
  input: GeneratorInput,
  isFree: (key: string) => Promise<boolean> | boolean,
  maxTries = 40,
): Promise<string> {
  let tries = 0;
  for (const c of usernameCandidates(input)) {
    if (++tries > maxTries) break;
    if (await isFree(usernameKeyOf(c))) return c;
  }
  const slug = safeSlug(input.name, input.code).slice(0, 10).replace(/_+$/g, "");
  for (let i = 0; tries < maxTries; i++, tries++) {
    const h = createHash("sha256").update(`${input.code}:${i}`).digest();
    let tail = "";
    for (let j = 0; j < 8; j++) tail += BASE32[h[j]! % 32];
    const c = `${slug}_${tail}`.slice(0, USERNAME_MAX);
    if (staticUsernameProblem(c) === null && (await isFree(usernameKeyOf(c)))) return c;
  }
  throw new Error("generateUsername: no free username after the allowed tries");
}

/** Does a stored key satisfy the B8 verification rule? */
export function isValidUsernameKey(key: string | null | undefined): boolean {
  return typeof key === "string" && USERNAME_KEY_RE.test(key);
}
