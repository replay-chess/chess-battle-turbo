// The acknowledgement a visitor gets after the contact form (phase-11 plan §7.3 A3 step 7, §9.5: sent only while
// today's count is under the acknowledgement budget). Plain text. It never repeats the visitor's message (an
// acknowledgement must not turn the form into a way to send arbitrary text to any address).

export function supportAckSubject(reference: string): string {
  return `We got your message (${reference})`;
}

export function supportAckText(reference: string): string {
  return [
    "Thanks for writing to ReplayChess.",
    "",
    `Your message reached us with reference ${reference}. We usually reply within one working day.`,
    "If you need to add something, reply to this email and keep the reference in the subject.",
    "",
    "ReplayChess",
    "",
  ].join("\n");
}

export function supportAckEmail(reference: string, to: string) {
  return { to, subject: supportAckSubject(reference), text: supportAckText(reference) };
}
