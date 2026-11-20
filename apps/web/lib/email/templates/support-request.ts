// The support copy of a contact message (phase-11 plan §7.3 A3 step 7-8). Plain text; the subject is
// `[RC-…] <Topic>: <first 60 characters of the message>` on one line. The visitor's address is only the reply-to
// (set by the caller from the zod-validated value), never the sender.
import { CONTACT_TOPIC_LABELS, type ContactFormTopic } from "@/lib/support/contact-rules";

export const SUPPORT_SUBJECT_PREVIEW = 60;

export type SupportRequestEmailInput = {
  reference: string;
  name: string;
  email: string;
  topic: ContactFormTopic;
  message: string;
  /** Where the visitor came from and what they referred to (ContactContextV1, all optional). */
  context?: { path?: string; ref?: string; appEnv?: string; deviceClass?: string } | null;
  signedIn: boolean;
  receivedAt: Date;
};

function oneLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

export function supportRequestSubject(input: Pick<SupportRequestEmailInput, "reference" | "topic" | "message">): string {
  const preview = oneLine(input.message);
  const cut = preview.length > SUPPORT_SUBJECT_PREVIEW ? `${preview.slice(0, SUPPORT_SUBJECT_PREVIEW).trimEnd()}…` : preview;
  return `[${input.reference}] ${CONTACT_TOPIC_LABELS[input.topic]}: ${cut}`;
}

export function supportRequestText(input: SupportRequestEmailInput): string {
  const ctx = input.context ?? {};
  const lines = [
    `Reference: ${input.reference}`,
    `From: ${oneLine(input.name)} <${input.email}>`,
    `Topic: ${CONTACT_TOPIC_LABELS[input.topic]}`,
    `Signed in: ${input.signedIn ? "yes" : "no"}`,
    `Received: ${input.receivedAt.toISOString()}`,
  ];
  if (ctx.path) lines.push(`Page: ${ctx.path}`);
  if (ctx.ref) lines.push(`Ref: ${ctx.ref}`);
  if (ctx.appEnv) lines.push(`Site: ${ctx.appEnv}`);
  if (ctx.deviceClass) lines.push(`Device: ${ctx.deviceClass}`);
  return `${lines.join("\n")}\n\n${input.message}\n\n-- \nReply to this email to answer the visitor directly.\n`;
}

export function supportRequestEmail(input: SupportRequestEmailInput, supportInbox: string) {
  return {
    to: supportInbox,
    replyTo: input.email,
    subject: supportRequestSubject(input),
    text: supportRequestText(input),
  };
}
