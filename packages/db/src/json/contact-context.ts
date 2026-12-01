// JSON column registry entry of M11 (phase-11 plan 6.1, 7.3 A3): support_requests.context, ContactContextV1
// { v: 1, path?, ref?, appEnv, deviceClass? } (≈ 100 B typical; the plan's "≤ 300 B" holds for any real page path,
// and 340 B is the hard cap at every field's maximum: a 200-character path plus a 64-character ref). Written by POST /api/contact from the validated request
// (`context.path` / `context.ref`), the server's app env and the device class; read by support only (the plain-text
// email and abuse review). It never holds the message, the email address or anything else the visitor typed.
import { z } from "zod";

/** The serialised size the writer refuses to exceed: every field at its maximum fits (336 B). */
export const CONTACT_CONTEXT_MAX_BYTES = 340;

export const CONTACT_DEVICE_CLASSES = ["desktop", "ipad_l", "ipad_p", "phone"] as const;

export const ContactContextV1 = z.strictObject({
  v: z.literal(1),
  /** The page the form was opened from (an internal path, no query). */
  path: z.string().startsWith("/").max(200).optional(),
  /** A game, review or reference the visitor was looking at (`?ref=`), URL-safe characters only. */
  ref: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  /** NEXT_PUBLIC_APP_ENV of the build that stored the row. */
  appEnv: z.enum(["local", "dev", "test", "production"]),
  deviceClass: z.enum(CONTACT_DEVICE_CLASSES).optional(),
});
export type ContactContextV1 = z.infer<typeof ContactContextV1>;

/** Writer side: validates, drops the query and hash of `path`, enforces the size cap. Throws on a bad document. */
export function buildContactContext(doc: unknown): ContactContextV1 {
  const parsed = ContactContextV1.parse(doc);
  const out: ContactContextV1 = parsed.path ? { ...parsed, path: parsed.path.split(/[?#]/)[0] || "/" } : parsed;
  const size = Buffer.byteLength(JSON.stringify(out), "utf8");
  if (size > CONTACT_CONTEXT_MAX_BYTES) throw new Error(`ContactContextV1 is ${size} B (> ${CONTACT_CONTEXT_MAX_BYTES})`);
  return out;
}

/** Reader side: the document, or null for a value that is not a valid v1 document. */
export function parseContactContext(raw: unknown): ContactContextV1 | null {
  const r = ContactContextV1.safeParse(raw);
  return r.success ? r.data : null;
}
