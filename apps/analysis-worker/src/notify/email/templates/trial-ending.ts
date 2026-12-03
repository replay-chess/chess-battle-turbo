// TRIAL_ENDING (phase-10 plan §8.17): plan, price and date in the member's zone (already in the row's title/body),
// [Manage membership] and the one-trial note. Transactional: no unsubscribe link, a footer link to settings.
import { layout, type RenderedEmail } from "./layout";
import type { TemplateInput } from "./types";

export function trialEndingEmail(i: TemplateInput): RenderedEmail {
  return {
    subject: i.title,
    ...layout({
      base: i.base,
      firstName: i.firstName,
      preview: i.body,
      heading: i.title,
      paragraphs: [i.body, "If Coaching isn't for you, cancel before then and you won't be charged."],
      action: { label: "Manage membership", path: i.url ?? "/settings/membership" },
      note: "The free trial can be used once per account.",
      unsubscribeUrl: null,
    }),
  };
}
