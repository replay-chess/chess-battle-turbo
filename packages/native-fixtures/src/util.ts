// The frozen clock and the repeatable refs.
import { createHash } from "node:crypto";

export const NOW = new Date("2026-12-24T18:30:00.000Z");
export const NOW_ISO = NOW.toISOString();
export const NOW_MS = NOW.getTime();
/** The member's zone (UTC in winter, so the local time is 18:30). */
export const TZ = "Europe/London";
export const DAY_START_HOUR = 4;

const MIN = 60_000;
export const minutes = (n: number): number => n * MIN;
export const hours = (n: number): number => n * 60 * MIN;
export const days = (n: number): number => n * 24 * 60 * MIN;

/** ISO time `ms` after (or before) the frozen now. */
export const isoAt = (ms: number): string => new Date(NOW_MS + ms).toISOString();
/** "2026-12-24T16:12" → an ISO time in UTC. */
export const utc = (local: string): string => new Date(`${local}${local.length === 16 ? ":00" : ""}Z`).toISOString();

const hash = (text: string): Buffer => createHash("sha256").update(text).digest();

/** A cuid-shaped ref that is always the same for the same name. */
export function refOf(name: string): string {
  let n = BigInt(`0x${hash(name).toString("hex")}`);
  let out = "cm";
  while (out.length < 25) {
    out += "0123456789abcdefghijklmnopqrstuvwxyz"[Number(n % 36n)];
    n /= 36n;
  }
  return out;
}

/** A Crockford code (share codes in lower case, challenge codes in upper case). */
export function codeOf(name: string, alphabet = "0123456789abcdefghjkmnpqrstvwxyz"): string {
  return Array.from(hash(name).subarray(0, 8), (b) => alphabet[b % 32]).join("");
}

export function uuidOf(name: string): string {
  const h = hash(name).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** A signed 64-bit number for the mistake card keys. */
export const int64Of = (name: string): bigint => hash(name).readBigInt64BE(0);

export function must<T>(value: T | null | undefined, what = "value"): T {
  if (value === null || value === undefined) throw new Error(`missing ${what}`);
  return value;
}
