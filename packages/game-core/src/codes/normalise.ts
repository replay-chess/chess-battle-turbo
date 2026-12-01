// Code normalisation (phase-09 plan 8.9) for what people type or paste: strip hyphens and spaces, read O as 0 and
// I / L as 1, upper-case challenge codes and lower-case share codes (P3's alphabet), refuse U and any length ≠ 8.

import { CHALLENGE_CODE_RE } from "./challenge";

export type CodeKind = "challenge" | "share";

/** P3's share codes: 8 lower-case Crockford characters (`SHARE_CODE_ALPHABET` in contracts' http/share.ts). */
const SHARE_CODE_RE = /^[0-9a-hjkmnp-tv-z]{8}$/;

/** The canonical code, or null when the input cannot be one. */
export function normaliseCode(kind: CodeKind, input: string): string | null {
  if (typeof input !== "string" || input.length > 64) return null;
  const upper = input
    .replace(/[\s-]+/g, "")
    .toUpperCase()
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (upper.length !== 8 || upper.includes("U")) return null;
  if (kind === "challenge") return CHALLENGE_CODE_RE.test(upper) ? upper : null;
  const lower = upper.toLowerCase();
  return SHARE_CODE_RE.test(lower) ? lower : null;
}
