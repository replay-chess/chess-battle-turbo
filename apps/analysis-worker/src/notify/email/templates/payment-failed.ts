// PAYMENT_FAILED (phase-10 plan §7.5 `payment.failed`): provider-neutral copy, one action. Transactional.
import { layout, type RenderedEmail } from "./layout";
import type { TemplateInput } from "./types";

export function paymentFailedEmail(i: TemplateInput): RenderedEmail {
  return {
    subject: "Your payment didn't go through",
    ...layout({
      base: i.base,
      firstName: i.firstName,
      preview: i.body,
      heading: i.title || "Your payment didn't go through",
      paragraphs: [i.body, "Update your payment method to keep Coaching. Your games, reviews and training stay as they are."],
      action: { label: "Update payment", path: i.url ?? "/settings/membership" },
      unsubscribeUrl: null,
    }),
  };
}
