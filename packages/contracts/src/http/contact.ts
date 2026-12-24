// Contact form (phase-11 plan §7.1 A3, §7.2, §7.3 A3, §8.11; D9, D20). `POST /api/contact` stores a support_requests
// row (durable: "nothing was lost") and answers 202 with a reference `RC-<20000 + id>`; the email goes out in after().
// Limits: a 2 / 60 s burst bucket by IP, then durable counts from support_requests (5 / h per IP hash, 3 / h per
// email; SPAM rows count). `website` is a honeypot: a non-empty value stores the row as SPAM, answers a real-looking
// 202 and sends nothing. Idempotency-Key required.
import { z } from "zod";

export const CONTACT_TOPICS = ["billing", "importing", "coach", "bug", "other"] as const;
export const ContactTopic = z.enum(CONTACT_TOPICS);
export type ContactTopic = z.infer<typeof ContactTopic>;

/** The DB enum SupportTopic (M11) for each wire topic. */
export const CONTACT_TOPIC_DB = {
  billing: "BILLING",
  importing: "IMPORTING",
  coach: "COACH",
  bug: "BUG",
  other: "OTHER",
} as const satisfies Record<ContactTopic, string>;

/** Field limits, mirrored by support_requests' VarChar columns (M11). */
export const CONTACT_NAME_MAX = 120;
export const CONTACT_EMAIL_MAX = 254;
export const CONTACT_MESSAGE_MIN = 10;
export const CONTACT_MESSAGE_MAX = 5000;
/** Body limit of POST /api/contact (plan §7.1). */
export const CONTACT_MAX_BODY_BYTES = 16_384;
/** Durable limits counted from support_requests over the last hour (D20). */
export const CONTACT_LIMIT_PER_IP_HOUR = 5;
export const CONTACT_LIMIT_PER_EMAIL_HOUR = 3;
/**
 * Messages of one signed-in user over the last hour, whatever the IP or address (docs/native, 01-http-api.md B1): the
 * native apps' requests skip the browser bot check, so this is what bounds an account.
 */
export const CONTACT_LIMIT_PER_USER_HOUR = 5;
/** The reference is `RC-` + (CONTACT_REFERENCE_BASE + id). */
export const CONTACT_REFERENCE_BASE = 20_000;

/**
 * NUL characters are dropped from free text before any other rule (FIX-1, verify-1 correctness 2): Postgres refuses
 * U+0000 in text and jsonb (SQLSTATE 22021), so a message pasted from a terminal with one in it failed with a 500 on
 * every retry. Removing it changes nothing a person can see.
 */
const withoutNul = (s: string) => (s.includes("\0") ? s.replaceAll("\0", "") : s);

export const ContactRequest = z.object({
  name: z.string().overwrite(withoutNul).trim().min(1).max(CONTACT_NAME_MAX),
  email: z.string().trim().toLowerCase().max(CONTACT_EMAIL_MAX).pipe(z.email()),
  topic: ContactTopic,
  message: z.string().overwrite(withoutNul).trim().min(CONTACT_MESSAGE_MIN).max(CONTACT_MESSAGE_MAX),
  /** Honeypot; must be empty. */
  website: z.string().overwrite(withoutNul).max(200).optional(),
  context: z
    .object({
      path: z.string().overwrite(withoutNul).startsWith("/").max(200).optional(),
      ref: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
    })
    .optional(),
});
export type ContactRequest = z.infer<typeof ContactRequest>;

export const ContactReference = z.string().regex(/^RC-\d{5,}$/);

export const ContactResponse = z.object({ reference: ContactReference });
export type ContactResponse = z.infer<typeof ContactResponse>;

/** `RC-20418` for row id 418. */
export function contactReference(id: bigint | number): string {
  return `RC-${BigInt(CONTACT_REFERENCE_BASE) + BigInt(id)}`;
}
