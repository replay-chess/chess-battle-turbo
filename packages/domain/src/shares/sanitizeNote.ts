// The shared-position note as it is stored and shown (phase-09 plan §8.10 "Note sanitising", §11.2, §11.3). The note
// is the only free text a member publishes on `/s/<code>`, so nothing in it may lead elsewhere or reach a person:
//   NFKC → control and format characters (zero-width, bidi, soft hyphen) removed, line breaks become spaces → e-mail
//   addresses, URLs and bare domains removed → phone-number-like runs (≥ 8 digits) removed → blocklisted words become
//   "…" → whitespace collapsed → trimmed to 140 characters (code points, never half a surrogate pair) → empty = null.
// The page renders it as plain text (React escapes it; no Markdown).
import { SHARE_NOTE_MAX } from "@repo/contracts/http/play-paths";
import { BLOCKED_WORD_REPLACEMENT, blocklistPattern } from "@repo/contracts/moderation/blocklist";

/** Line breaks and tabs become spaces first, so words on two lines stay two words. */
const BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]/g;
/** Every other control (Cc) and format (Cf: zero-width, bidi marks, soft hyphen, BOM) character. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
/** The plan's rule: a scheme or `www.` up to the next space, or a bare domain on a common TLD (with any path). */
const URL_OR_DOMAIN = /(https?:\/\/|www\.)\S+|\b[\w-]+\.(com|net|org|io|gg|tv|me|ly|app|xyz)\b\S*/gi;
/** A run of digits with the separators people put in phone numbers; removed when it holds 8 digits or more. */
const DIGIT_RUN = /\+?\(?\d[\d\s().\-/]*\d\)?/g;
const PHONE_MIN_DIGITS = 8;

function dropPhoneRuns(text: string): string {
  return text.replace(DIGIT_RUN, (run) => ((run.match(/\d/g)?.length ?? 0) >= PHONE_MIN_DIGITS ? " " : run));
}

/** Cuts to `max` code points (an emoji is never split) and trims again. */
function clip(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join("").trimEnd();
}

/** The stored note, or null when nothing is left. */
export function sanitizeNote(raw: string | null | undefined, max: number = SHARE_NOTE_MAX): string | null {
  if (typeof raw !== "string") return null;
  let text = raw.normalize("NFKC").replace(BREAKS, " ").replace(INVISIBLE, "");
  text = text.replace(EMAIL, " ").replace(URL_OR_DOMAIN, " ");
  text = dropPhoneRuns(text);
  text = text.replace(blocklistPattern(), BLOCKED_WORD_REPLACEMENT);
  text = text.replace(/\s+/g, " ").trim();
  text = clip(text, max);
  return text === "" ? null : text;
}
