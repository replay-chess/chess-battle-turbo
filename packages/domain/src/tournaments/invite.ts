// Invite codes, slugs and the signed inviter tag (phase-12 plan D12-2, §8.8, §6.6, §7.3 ADM-8b).
// - `inviteCode`: 8 Crockford base32 characters from `crypto.randomInt` (unique in the column; P2002 → retry). Admins
//   rotate it to invalidate every shared link. The code grants the join; nothing else does.
// - Inviter tag `i = <sqid(userId)>.<hmac6>`, hmac6 = the first 6 Crockford base32 characters of
//   HMAC-SHA256(key, "t:" + tournamentId + ":u:" + userId). Display-only attribution ("You're invited by vera_b"):
//   it never grants access. The key (`TOURNAMENT_INVITE_SECRET`) is passed in by the caller, never read from env here.
// - Slugs: `slugify(name)` (lowercase ASCII words joined by `-`, ≤ 72) + `-` + 3 Crockford characters.
// Server-only in practice (node:crypto): clients import `@repo/domain/tournaments/<module>` for the pure rules instead.

import crypto from "node:crypto";
import Sqids from "sqids";

/** Crockford base32 (no I, L, O, U). */
export const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const INVITE_CODE_LENGTH = 8;
export const INVITE_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/** A new invite code: 8 uniformly random Crockford characters (40 bits). */
export function newInviteCode(): string {
  let s = "";
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) s += CROCKFORD[crypto.randomInt(CROCKFORD.length)];
  return s;
}

/**
 * A typed or pasted code in canonical form, or null: case-insensitive, hyphens and spaces dropped, and Crockford's
 * read-alikes mapped (I, L → 1; O → 0). The DB lookup uses the result.
 */
export function normalizeInviteCode(input: string): string | null {
  const s = input
    .trim()
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
  return INVITE_CODE_RE.test(s) ? s : null;
}

// ---- Slugs ---------------------------------------------------------------------------------------------------------

export const SLUG_BASE_MAX = 72;
export const SLUG_SUFFIX_LENGTH = 3;

/** `"Sunday Fischer Cup!"` → `"sunday-fischer-cup"`: ASCII (accents folded), `[a-z0-9]` words joined by `-`, ≤ 72. */
export function slugify(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  let out = "";
  for (const w of words) {
    const next = out ? `${out}-${w}` : w;
    if (next.length > SLUG_BASE_MAX) {
      if (!out) out = w.slice(0, SLUG_BASE_MAX);
      break;
    }
    out = next;
  }
  return out || "tournament";
}

/**
 * The tournament slug: `slugify(name)` + `-` + 3 lower-case Crockford characters from SHA-256 of `seed` and `attempt`
 * (seed = the tournament's `referenceId`, so the backfill and the seed are deterministic; on a unique violation the
 * caller retries with `attempt + 1`). `"Sunday Fischer Cup"` → `"sunday-fischer-cup-7q2"`. At most 76 characters.
 */
export function slugFor(name: string, seed: string, attempt = 0): string {
  if (!Number.isInteger(attempt) || attempt < 0) throw new RangeError("attempt must be a non-negative integer");
  const h = crypto.createHash("sha256").update(`${seed}\u0000${attempt}`).digest();
  return `${slugify(name)}-${base32(h, SLUG_SUFFIX_LENGTH).toLowerCase()}`;
}

/** The first `chars` Crockford characters of `bytes` read as a big-endian bit string. */
function base32(bytes: Uint8Array, chars: number): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(acc >> bits) & 31];
      if (out.length === chars) return out;
    }
    acc &= (1 << bits) - 1;
  }
  throw new RangeError("not enough bytes");
}

// ---- Inviter tag ---------------------------------------------------------------------------------------------------

// The alphabet, minimum length and an empty blocklist are pinned so a sqids release that changed its defaults could not
// change a tag in a link already shared. The sqid is opaque, not secret; the HMAC makes the tag unforgeable.
const TAG_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // lower-case, no 0/1/i/l/o read-alikes
const TAG_MIN_LENGTH = 6;
const sqids = new Sqids({ alphabet: TAG_ALPHABET, minLength: TAG_MIN_LENGTH, blocklist: new Set<string>() });
export const HMAC_TAG_LENGTH = 6;
const TAG_RE = /^([a-z0-9]{6,16})\.([0-9A-Za-z]{6})$/;
/** Shortest accepted key (bytes, or characters of a string key). */
export const INVITE_KEY_MIN_LENGTH = 32;

export type InviteKey = string | Uint8Array;
export type DbId = bigint | number;

function keyOf(key: InviteKey): Uint8Array {
  const k = typeof key === "string" ? Buffer.from(key, "utf8") : key;
  if (k.length < INVITE_KEY_MIN_LENGTH) throw new RangeError(`the invite key needs at least ${INVITE_KEY_MIN_LENGTH} bytes`);
  return k;
}

function idOf(id: DbId): bigint {
  const v = typeof id === "bigint" ? id : Number.isSafeInteger(id) ? BigInt(id) : -1n;
  if (v < 1n || v > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("ids are positive safe integers");
  return v;
}

function hmac6(tournamentId: bigint, userId: bigint, key: Uint8Array): string {
  const mac = crypto.createHmac("sha256", key).update(`t:${tournamentId}:u:${userId}`).digest();
  return base32(mac, HMAC_TAG_LENGTH);
}

/** `"k3m9x2.TQ4HZM"`: the participant's or admin's own tag for this tournament's links. */
export function inviterTag(tournamentId: DbId, userId: DbId, key: InviteKey): string {
  const t = idOf(tournamentId);
  const u = idOf(userId);
  return `${sqids.encode([Number(u)])}.${hmac6(t, u, keyOf(key))}`;
}

/**
 * The inviter's user id when `tag` was made for this tournament with this key, else null (malformed, a non-canonical
 * sqid, another tournament, a flipped character). The caller still loads the user: a deleted user or one the viewer
 * blocked shows no inviter line.
 */
export function verifyInviterTag(tag: string | null | undefined, tournamentId: DbId, key: InviteKey): bigint | null {
  const k = keyOf(key);
  if (!tag) return null;
  const m = TAG_RE.exec(tag);
  if (!m) return null;
  const sqid = m[1]!;
  const mac = m[2]!;
  const nums = sqids.decode(sqid);
  if (nums.length !== 1 || sqids.encode(nums) !== sqid) return null; // one canonical encoding per id
  const n = nums[0]!;
  if (!Number.isSafeInteger(n) || n < 1) return null;
  const userId = BigInt(n);
  const expected = Buffer.from(hmac6(idOf(tournamentId), userId, k), "utf8");
  const given = Buffer.from(mac.toUpperCase(), "utf8");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected) ? userId : null;
}

// ---- Links ---------------------------------------------------------------------------------------------------------

/** The short share link: `${site}/join-tournament/7Q2KX9MD?i=k3m9x2.TQ4HZM` (the tag is optional). */
export function inviteUrl(siteUrl: string, code: string, tag?: string | null): string {
  const base = `${siteUrl.replace(/\/+$/, "")}/join-tournament/${encodeURIComponent(code)}`;
  return tag ? `${base}?i=${encodeURIComponent(tag)}` : base;
}

/** Where the short link redirects (307): `/t/sunday-fischer-cup-7q2/join?c=7Q2KX9MD&i=k3m9x2.TQ4HZM`. */
export function joinPath(slug: string, code?: string | null, tag?: string | null): string {
  const q = new URLSearchParams();
  if (code) q.set("c", code);
  if (tag) q.set("i", tag);
  const qs = q.toString();
  return `/t/${encodeURIComponent(slug)}/join${qs ? `?${qs}` : ""}`;
}
