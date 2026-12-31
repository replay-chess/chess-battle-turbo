// The zod-free profile rules (phase-10 plan §5.2 "Profile edit", §7.2, §8.6, §8.16; api-perf AP-12): patterns,
// lengths, messages and pure check functions shared by the server (profile.ts / players.ts build their zod schemas
// from these constants) and the client forms (`/profile/edit`, the Account › Username field), so both agree and no
// zod reaches the form's first load. This module imports nothing (profile.rules.test.ts scans its source).
//
// The reserved-name and blocked-word lists are server data (WEB/lib/profile/{reserved,blocked-words}.ts, owned by
// the schema package); the client shows `reserved` only after the availability lookup answers.

// ── Usernames (§8.6, D10) ────────────────────────────────────────────────────────────────────────────────────────
/** 3–20 characters, starts with a letter or digit, then letters, digits or `_`. Stored as typed. */
export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_]{2,19}$/;
/** `usernameKey` = lower(username): the unique, case-insensitive key (and the `player:{key}` cache tag). */
export const USERNAME_KEY_RE = /^[a-z0-9][a-z0-9_]{2,19}$/;
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;
/** A username can change once per this many days … */
export const USERNAME_COOLDOWN_DAYS = 30;
/** … and the old handle redirects (and stays reserved for others) for this many days. */
export const USERNAME_HISTORY_DAYS = 90;
/** The availability lookup's client debounce (§5.2 Settings › Account). */
export const USERNAME_CHECK_DEBOUNCE_MS = 300;

export const USERNAME_AVAILABILITY_REASONS = ["invalid", "reserved", "taken", "cooldown"] as const;
export type UsernameAvailabilityReason = (typeof USERNAME_AVAILABILITY_REASONS)[number];

/** The case-insensitive key of a username. */
export function usernameKeyOf(username: string): string {
  return username.toLowerCase();
}

/** What a typed handle becomes before the regex: trimmed, one leading `@` dropped. */
export function normaliseUsernameInput(raw: string): string {
  const t = raw.trim();
  return t.startsWith("@") ? t.slice(1) : t;
}

/** The format check (regex only; reserved/taken/cooldown need the server). */
export function checkUsernameFormat(username: string): string | null {
  if (username.length < USERNAME_MIN) return MSG.usernameShort;
  if (username.length > USERNAME_MAX) return MSG.usernameLong;
  if (!USERNAME_RE.test(username)) return MSG.usernameChars;
  return null;
}

// ── Display name (§8.16) ────────────────────────────────────────────────────────────────────────────────────────
export const DISPLAY_NAME_MIN = 3;
export const DISPLAY_NAME_MAX = 24;
/** Letters, numbers, spaces, dots and dashes (Unicode letters and digits). */
export const DISPLAY_NAME_RE = /^[\p{L}\p{N} .\-]+$/u;

/** NFC, trimmed, internal whitespace collapsed (what the server stores). */
export function normaliseDisplayName(raw: string): string {
  return raw.normalize("NFC").trim().replace(/\s+/g, " ");
}

/** The first failing rule's message, or null (checks the normalised value). */
export function checkDisplayName(raw: string): string | null {
  const v = normaliseDisplayName(raw);
  if (v.length < DISPLAY_NAME_MIN) return MSG.nameShort;
  if (v.length > DISPLAY_NAME_MAX) return MSG.nameLong;
  if (!DISPLAY_NAME_RE.test(v)) return MSG.nameChars;
  return null;
}

// ── Bio (§8.16) ─────────────────────────────────────────────────────────────────────────────────────────────────
export const BIO_MAX = 160;
/**
 * Anything that reads as a link: a scheme, `www.`, an e-mail-like `x@y.z`, or a bare `name.tld` with a common TLD.
 * Bios are plain text; the check stops casual link spam, the report flow covers the rest.
 */
export const BIO_LINK_RE =
  /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.|[^\s@]+@[^\s@]+\.[a-z]{2,}|\b[a-z0-9-]{2,}\.(?:com|net|org|io|gg|tv|me|co|app|dev|xyz|ly|link|info|biz|ru|cn|in|uk|de|fr|site|online|shop|click|top)\b)/i;

/** Newlines collapsed to spaces, trimmed (what the server stores). */
export function normaliseBio(raw: string): string {
  return raw.replace(/\s*[\r\n]+\s*/g, " ").trim();
}

export function checkBio(raw: string): string | null {
  const v = normaliseBio(raw);
  if (v.length > BIO_MAX) return MSG.bioLong;
  if (BIO_LINK_RE.test(v)) return MSG.bioLink;
  return null;
}

// ── Country ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** ISO 3166-1 alpha-2, upper case (null = "Not shown"). */
export const COUNTRY_CODE_RE = /^[A-Z]{2}$/;

// ── Avatar (D11, §8.16) ─────────────────────────────────────────────────────────────────────────────────────────
export const AVATAR_TYPES = ["image/webp", "image/png", "image/jpeg"] as const;
export type AvatarType = (typeof AVATAR_TYPES)[number];
/** Declared upload size limit (2 MiB) and the server's HEAD check. */
export const AVATAR_MAX_BYTES = 2_097_152;
/** The browser resizes to this square before upload. */
export const AVATAR_SIZE_PX = 256;
/** Presigned PUT lifetime. */
export const AVATAR_UPLOAD_EXPIRY_SEC = 300;
/** `avatars/<userRef>/<uuid>.<ext>`: the key prefix is bound to the caller's ref. */
export const AVATAR_KEY_RE = /^avatars\/c[a-z0-9]{20,31}\/[0-9a-f-]{36}\.(webp|png|jpg)$/;
export const AVATAR_EXT: Readonly<Record<AvatarType, "webp" | "png" | "jpg">> = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
};

export function checkAvatarFile(type: string, bytes: number): "type" | "too_large" | null {
  if (!(AVATAR_TYPES as readonly string[]).includes(type)) return "type";
  if (bytes > AVATAR_MAX_BYTES) return "too_large";
  return null;
}

/** First letters of the first two words of `displayName ?? username`, upper case (§8.16). */
export function initialsOf(displayName: string | null | undefined, username?: string | null): string {
  const source = (displayName ?? "").trim() || (username ?? "").trim();
  const words = source.split(/[\s._-]+/u).filter(Boolean);
  const letters = words.slice(0, 2).map((w) => Array.from(w)[0] ?? "");
  return letters.join("").toUpperCase().slice(0, 2);
}

// ── Visibility ──────────────────────────────────────────────────────────────────────────────────────────────────
export const PROFILE_VISIBILITIES = ["public", "private"] as const;
export type ProfileVisibility = (typeof PROFILE_VISIBILITIES)[number];

/** The profile edit form's client debounce (§5.2). */
export const PROFILE_CHECK_DEBOUNCE_MS = 150;

// ── Messages (board copy, §4.4 / §4.12) ─────────────────────────────────────────────────────────────────────────
export const MSG = {
  nameShort: "Use at least 3 characters.",
  nameLong: "Use 24 characters or fewer.",
  nameChars: "Letters, numbers, spaces, dots and dashes only.",
  bioLong: "Keep it to 160 characters.",
  bioLink: "No links in your bio.",
  usernameShort: "Use at least 3 characters.",
  usernameLong: "Use 20 characters or fewer.",
  usernameChars: "Start with a letter or number, then letters, numbers or _.",
  usernameCase: "Usernames are not case-sensitive.",
  usernameTaken: "That username is taken.",
  usernameReserved: "That username is reserved.",
  avatarType: "Use a PNG or JPG.",
  avatarNetwork: "Upload failed. Try again.",
  avatarHint: "PNG or JPG, square works best, up to 2 MB.",
  nothingToUpdate: "Nothing to update",
} as const;

/** "That file is 4.2 MB. Use a PNG or JPG under 2 MB." */
export function avatarTooLargeMessage(bytes: number): string {
  const mb = Math.round((bytes / 1_048_576) * 10) / 10;
  return `That file is ${mb} MB. Use a PNG or JPG under 2 MB.`;
}
