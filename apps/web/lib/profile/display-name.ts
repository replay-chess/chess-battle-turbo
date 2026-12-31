/**
 * Display-name rules (P10 §8.16): NFC-normalised, trimmed, internal whitespace collapsed, 3–24 characters of letters,
 * digits, spaces, dots and dashes, not unique, and not a reserved word (checked on the lowercased name). A thin, pure
 * wrapper around CT/http/profile.rules.ts; the reserved list is server data, so it comes in as a predicate.
 */
import {
  checkDisplayName,
  DISPLAY_NAME_MAX,
  DISPLAY_NAME_MIN,
  initialsOf,
  MSG,
  normaliseDisplayName,
} from "@repo/contracts/http/profile.rules";

export { DISPLAY_NAME_MAX, DISPLAY_NAME_MIN, initialsOf, normaliseDisplayName };

/** Shown when a display name is a reserved word ("admin", "support", …). */
export const DISPLAY_NAME_RESERVED_MESSAGE = "That name is reserved. Pick another.";

export type DisplayNameCheck = { ok: true; value: string } | { ok: false; message: string; reason: "rule" | "reserved" };

/**
 * The first failing rule, else the normalised value. `isReserved` receives the lowercased name (the server passes the
 * reserved-word lookup of WEB/lib/profile/reserved.ts; the client form passes nothing and leaves it to the server).
 */
export function validateDisplayName(raw: string, isReserved?: (lowercased: string) => boolean): DisplayNameCheck {
  const message = checkDisplayName(raw);
  if (message) return { ok: false, message, reason: "rule" };
  const value = normaliseDisplayName(raw);
  if (isReserved?.(value.toLowerCase())) return { ok: false, message: DISPLAY_NAME_RESERVED_MESSAGE, reason: "reserved" };
  return { ok: true, value };
}

/** The counter under the field ("12 / 24"), on the normalised value the server stores. */
export function displayNameCounter(raw: string): { used: number; max: number; over: boolean; short: boolean; text: string } {
  const used = normaliseDisplayName(raw).length;
  return { used, max: DISPLAY_NAME_MAX, over: used > DISPLAY_NAME_MAX, short: used < DISPLAY_NAME_MIN, text: `${used} / ${DISPLAY_NAME_MAX}` };
}

/** The name every surface shows: the member's own display name, else the Clerk name, else the username. */
export function shownName(user: { displayName?: string | null; name?: string | null; username?: string | null }): string {
  const pick = [user.displayName, user.name, user.username].find((v) => typeof v === "string" && v.trim().length > 0);
  return pick ? normaliseDisplayName(pick) : "Player";
}

export const DISPLAY_NAME_MESSAGES = { short: MSG.nameShort, long: MSG.nameLong, chars: MSG.nameChars } as const;
