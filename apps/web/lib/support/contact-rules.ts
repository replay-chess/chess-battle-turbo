// Contact form rules for the browser (phase-11 plan S9, §7.2 `ContactRequest`). The form validates with these before it
// sends; the server validates again with the contract's zod schema. This module is client-safe on purpose: the
// marketing pages refuse zod in their chunks (scripts/check-bundle-budgets.mjs P11 rows), so the limits are copied here
// from @repo/contracts/http/contact and lib/support/contact.test.ts fails if the two ever drift.

export const CONTACT_FORM_TOPICS = ["billing", "importing", "coach", "bug", "other"] as const;
export type ContactFormTopic = (typeof CONTACT_FORM_TOPICS)[number];

/** The board's Topic options (V3Contact), in order. */
export const CONTACT_TOPIC_LABELS: Record<ContactFormTopic, string> = {
  billing: "Billing and membership",
  importing: "Importing games",
  coach: "The coach",
  bug: "A bug",
  other: "Something else",
};

export const CONTACT_FORM_LIMITS = {
  nameMax: 120,
  emailMax: 254,
  messageMin: 10,
  messageMax: 5000,
} as const;

export type ContactFormValues = { name: string; email: string; topic: ContactFormTopic; message: string };
export type ContactFieldErrors = Partial<Record<"name" | "email" | "message", string>>;

/** The board's inline errors (S9). */
export const CONTACT_FIELD_COPY = {
  name: "Enter your name.",
  email: "Enter a valid email address.",
  message: "Write at least 10 characters.",
  messageLong: "Keep it under 5,000 characters.",
} as const;

/** A pragmatic address check (the server applies zod's `z.email()`): one @, a dot in the domain, no spaces. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isContactTopic(v: string | null | undefined): v is ContactFormTopic {
  return !!v && (CONTACT_FORM_TOPICS as readonly string[]).includes(v);
}

/** Field errors for the values the visitor typed (empty object = valid). */
export function validateContactForm(v: Pick<ContactFormValues, "name" | "email" | "message">): ContactFieldErrors {
  const errors: ContactFieldErrors = {};
  const name = v.name.trim();
  if (!name || name.length > CONTACT_FORM_LIMITS.nameMax) errors.name = CONTACT_FIELD_COPY.name;
  const email = v.email.trim();
  if (!email || email.length > CONTACT_FORM_LIMITS.emailMax || !EMAIL_RE.test(email)) errors.email = CONTACT_FIELD_COPY.email;
  const message = v.message.trim();
  if (message.length < CONTACT_FORM_LIMITS.messageMin) errors.message = CONTACT_FIELD_COPY.message;
  else if (message.length > CONTACT_FORM_LIMITS.messageMax) errors.message = CONTACT_FIELD_COPY.messageLong;
  return errors;
}

/** The `?ref=` the checkout support link passes (`sub_…` or a checkout reference): the contract's pattern. */
export function contactRefParam(v: string | null | undefined): string | null {
  return v && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null;
}
