// ACCOUNT · export failed (phase-10 plan §7.8 EXPORT_BUILD: "Your export didn't finish"). Transactional.
import { layout, type RenderedEmail } from "./layout";
import type { TemplateInput } from "./types";

export function exportFailedEmail(i: TemplateInput): RenderedEmail {
  return {
    subject: "Your export didn't finish",
    ...layout({
      base: i.base,
      firstName: i.firstName,
      preview: "Something went wrong while building your data export.",
      heading: "Your export didn't finish",
      paragraphs: ["Something went wrong while we were building your data export. Nothing was shared with anyone.", "You can ask for a new export from your account settings."],
      action: { label: "Try again", path: i.url ?? "/settings/account" },
      unsubscribeUrl: null,
    }),
  };
}
