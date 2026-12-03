// ACCOUNT · email changed (phase-10 plan §7.5 Clerk `user.updated`): sent to the account's current (new) address.
// Transactional; no address in the body.
import { layout, type RenderedEmail } from "./layout";
import type { TemplateInput } from "./types";

export function emailChangedEmail(i: TemplateInput): RenderedEmail {
  return {
    subject: "Your sign-in email was changed",
    ...layout({
      base: i.base,
      firstName: i.firstName,
      preview: "The email address you sign in with was changed.",
      heading: "Your sign-in email was changed",
      paragraphs: ["The email address you sign in to ReplayChess with was just changed. From now on, our emails go to this address.", "If you didn't make this change, reply to this email straight away."],
      action: { label: "Review your account", path: i.url ?? "/settings/account" },
      unsubscribeUrl: null,
    }),
  };
}
