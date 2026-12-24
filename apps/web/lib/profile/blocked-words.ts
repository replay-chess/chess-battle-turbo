// The small profanity list for usernames (phase-10 plan §8.6): a substring match on the lower-case key, so `xfuckx`
// and `fuck_123` are refused. Kept to stems that rarely occur inside ordinary words (no `ass`, `cum`, `dick`, `cock`,
// `rape`: classic, document, dickens, peacock and grape are real names); the report flow (P5 reports, targetType USER)
// covers what a list cannot. Server data only.

export const BLOCKED_WORDS: readonly string[] = [
  "fuck",
  "fuk_",
  "shit",
  "cunt",
  "nigger",
  "nigga",
  "faggot",
  "bitch",
  "whore",
  "slut",
  "retard",
  "pussy",
  "penis",
  "vagina",
  "dildo",
  "jizz",
  "wank",
  "twat",
  "bollock",
  "asshole",
  "porn",
  "rapist",
  "hitler",
  "kkk",
];

/** Does the key contain a blocked word? (Underscores are kept: `f_u_c_k` is not chased; reports handle evasions.) */
export function containsBlockedWord(key: string): boolean {
  const k = key.toLowerCase();
  return BLOCKED_WORDS.some((w) => k.includes(w));
}

// ── Display names and bios (docs/native, 11-profile-settings-onboarding.md B13) ─────────────────────────────────────
// Free text in any language needs a word rule, not the handle's substring rule: Scunthorpe, Penistone and "en retard"
// (French: late) are fine, "wanker" and "fucking" are not. The same stems, matched per word.

/** Stems no ordinary word contains: refused anywhere inside a word. */
const TEXT_ANYWHERE = ["fuck", "nigger", "nigga", "faggot", "asshole", "arsehole", "dildo", "porn"] as const;
/** Stems refused as a whole word, or with one of these endings. */
const TEXT_STEMS = ["shit", "cunt", "bitch", "whore", "slut", "pussy", "penis", "vagina", "jizz", "wank", "twat", "bollock", "rapist"] as const;
const TEXT_ENDINGS = ["", "s", "es", "ed", "er", "ers", "ing", "y", "ty", "head", "hole", "face"] as const;
/** Refused only as exactly this word (`kkkk` is laughter in Portuguese; `retard` is a French word). */
const TEXT_EXACT: ReadonlySet<string> = new Set(["kkk", "retards", "retarded", "hitler", "fuk", ...TEXT_STEMS.flatMap((w) => TEXT_ENDINGS.map((e) => w + e))]);

/** Does a display name or a bio contain a blocked word? Case and accents are ignored; evasions are for the reports. */
export function containsBlockedText(text: string): boolean {
  const plain = text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
  return plain.split(/[^\p{L}\p{N}]+/u).some((word) => word !== "" && (TEXT_EXACT.has(word) || TEXT_ANYWHERE.some((w) => word.includes(w))));
}
