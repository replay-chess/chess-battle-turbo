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
