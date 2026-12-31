// Challenge codes (phase-09 plan 8.9): 5 random bytes (40 bits) → 8 Crockford base32 characters, upper case, from
// `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (no I, L, O, U). At 60 guesses a minute per IP a sweep takes ~35,000 years. The
// insert retries on a unique violation up to 3 times (the domain's `createChallenge`). Pure apart from the random
// source, which the caller may pass (tests); the default is the platform's CSPRNG (`crypto.getRandomValues`).

export const CHALLENGE_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CHALLENGE_CODE_LENGTH = 8;
/** Bytes of randomness per code (8 × 5 bits). */
export const CHALLENGE_CODE_BYTES = 5;
/** A stored or normalised challenge code. */
export const CHALLENGE_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
/** Insert attempts before giving up on unique violations. */
export const CHALLENGE_CODE_INSERT_ATTEMPTS = 3;

export function isChallengeCode(x: unknown): x is string {
  return typeof x === "string" && CHALLENGE_CODE_RE.test(x);
}

/** Exactly 5 bytes → the 8-character code (big-endian, 5 bits per character). */
export function encodeChallengeCode(bytes: Uint8Array): string {
  if (bytes.length !== CHALLENGE_CODE_BYTES) throw new Error("encodeChallengeCode: needs exactly 5 bytes");
  // 40 bits fit a double exactly (< 2^53): plain arithmetic, no BigInt.
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  let out = "";
  for (let i = 0; i < CHALLENGE_CODE_LENGTH; i++) {
    out = CHALLENGE_CODE_ALPHABET.charAt(value % 32) + out;
    value = Math.floor(value / 32);
  }
  return out;
}

export type RandomBytes = (n: number) => Uint8Array;

const cryptoBytes: RandomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** A new random challenge code. */
export function newChallengeCode(random: RandomBytes = cryptoBytes): string {
  return encodeChallengeCode(random(CHALLENGE_CODE_BYTES));
}
