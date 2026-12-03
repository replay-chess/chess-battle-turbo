// The other kinds (CHALLENGE, REVIEW_READY, PRODUCT_NEWS, TOURNAMENT_*, IMPORT_DONE): the row's title and body with
// one action to its URL. Bulk kinds get the unsubscribe line from the caller.
import { layout, type RenderedEmail } from "./layout";
import type { TemplateInput } from "./types";

export function genericEmail(i: TemplateInput, action = "Open ReplayChess"): RenderedEmail {
  return {
    subject: i.title,
    ...layout({
      base: i.base,
      firstName: i.firstName,
      preview: i.body,
      heading: i.title,
      paragraphs: [i.body],
      action: { label: action, path: i.url ?? "/" },
      unsubscribeUrl: i.unsubscribeUrl,
    }),
  };
}
