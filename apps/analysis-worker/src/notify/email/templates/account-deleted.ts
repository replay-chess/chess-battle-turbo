// The deletion confirmation (phase-10 plan §8.12 outbox step `email`): sent by ACCOUNT_PURGE to the sealed address of
// the deleted account, after the account is gone (no notification row, no link into the app beyond the home page).
import { layout, type RenderedEmail } from "./layout";
import type { TemplateInput } from "./types";

export function accountDeletedEmail(i: TemplateInput): RenderedEmail {
  return {
    subject: "Your ReplayChess account has been deleted",
    ...layout({
      base: i.base,
      firstName: i.firstName,
      preview: "Your account and its data have been deleted.",
      heading: "Your account has been deleted",
      paragraphs: [
        "Your ReplayChess account, your reviews, your mistake bank and your training history have been deleted. Games you played against other members stay in their archives under \"Deleted player\".",
        "Any membership was cancelled; you won't be charged again.",
      ],
      action: { label: "Visit ReplayChess", path: "/" },
      unsubscribeUrl: null,
      settingsLink: false,
    }),
  };
}
