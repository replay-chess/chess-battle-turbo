/**
 * Bio rules (P10 §8.16, §4.4): newlines collapsed to spaces, trimmed, ≤ 160 characters, no links. A thin, pure wrapper
 * around the zod-free contract rules (CT/http/profile.rules.ts) so the edit form, the server and the tests share one
 * definition; the server's zod `Bio` schema is built from the same constants.
 */
import { BIO_LINK_RE, BIO_MAX, checkBio, MSG, normaliseBio } from "@repo/contracts/http/profile.rules";

export { BIO_MAX };

/** What the server stores (null for an empty bio). */
export function bioForStorage(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const v = normaliseBio(raw);
  return v.length > 0 ? v : null;
}

/** True when the text reads as a link (`http://`, `www.`, `name@host.tld`, `example.com/x`); "e.g." does not. */
export function bioHasLink(raw: string): boolean {
  return BIO_LINK_RE.test(normaliseBio(raw));
}

export type BioCheck = { ok: true; value: string | null } | { ok: false; message: string };

/** The first failing rule's message, or the normalised value. */
export function validateBio(raw: string | null | undefined): BioCheck {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  const message = checkBio(raw);
  return message ? { ok: false, message } : { ok: true, value: bioForStorage(raw) };
}

/**
 * The counter under the field ("41 / 160"): counts the normalised text the way the server's `max(160)` does (UTF-16
 * code units), so the counter turns red exactly when the server would refuse.
 */
export function bioCounter(raw: string): { used: number; max: number; remaining: number; over: boolean; text: string } {
  const used = normaliseBio(raw).length;
  return { used, max: BIO_MAX, remaining: BIO_MAX - used, over: used > BIO_MAX, text: `${used} / ${BIO_MAX}` };
}

export const BIO_MESSAGES = { long: MSG.bioLong, link: MSG.bioLink } as const;
