// Words a shared-position note never shows (phase-09 plan §8.10 "Note sanitising"; §11.2 "XSS through notes"). The note
// is the only free text a member publishes on `/s/<code>`, so `sanitizeNote()` (@repo/domain/shares) replaces each
// whole-word, case-insensitive match with "…" before the note is stored. Small on purpose: common English profanity and
// insults aimed at a person. P12's moderation tools own a fuller list; this file stays zod-free and dependency-free so
// any package (web, domain, socket) can import it.

/** Lower-case words; matched as whole words (letters only around them), case-insensitive, after NFKC. */
export const NOTE_BLOCKLIST: readonly string[] = [
  "arse",
  "arsehole",
  "asshole",
  "bastard",
  "bitch",
  "bollocks",
  "bullshit",
  "cock",
  "cunt",
  "dick",
  "dickhead",
  "dumbass",
  "fag",
  "faggot",
  "fuck",
  "fucked",
  "fucker",
  "fucking",
  "motherfucker",
  "nigga",
  "nigger",
  "piss",
  "prick",
  "pussy",
  "retard",
  "retarded",
  "shit",
  "shitty",
  "slut",
  "twat",
  "wanker",
  "whore",
];

/** What a blocked word becomes. */
export const BLOCKED_WORD_REPLACEMENT = "…";

const ESCAPED = NOTE_BLOCKLIST.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

/**
 * A fresh global regex for the blocklist (whole words: no letter or digit right before or after). Built per call so a
 * caller's `lastIndex` never leaks between uses.
 */
export function blocklistPattern(): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${ESCAPED})(?![\\p{L}\\p{N}])`, "giu");
}
