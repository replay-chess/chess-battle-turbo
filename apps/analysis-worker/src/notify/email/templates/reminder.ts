// MISTAKES_DUE (phase-10 plan §8.11): "6 mistakes are due. About 4 minutes." Bulk (List-Unsubscribe).
import { layout, type RenderedEmail } from "./layout";
import { int, type TemplateInput } from "./types";

export function reminderEmail(i: TemplateInput): RenderedEmail {
  const due = int(i.data.due, 0);
  const subject = due > 0 ? `${due} ${due === 1 ? "mistake is" : "mistakes are"} due today` : "Your mistakes are due today";
  return {
    subject,
    ...layout({
      base: i.base,
      firstName: i.firstName,
      preview: i.body,
      heading: "Time for today's mistakes",
      paragraphs: [i.body, "A short session now keeps them from coming back in your games."],
      action: { label: "Start training", path: i.url ?? "/train" },
      unsubscribeUrl: i.unsubscribeUrl,
    }),
  };
}
