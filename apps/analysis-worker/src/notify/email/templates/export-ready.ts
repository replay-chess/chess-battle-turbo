// ACCOUNT · export ready (phase-10 plan §8.13): the download lives in Settings › Account (the link there is signed
// and short-lived; the email never carries the file URL). Transactional.
import { layout, type RenderedEmail } from "./layout";
import { str, type TemplateInput } from "./types";

export function exportReadyEmail(i: TemplateInput): RenderedEmail {
  const until = str(i.data.expiresOn);
  return {
    subject: "Your ReplayChess data is ready",
    ...layout({
      base: i.base,
      firstName: i.firstName,
      preview: "Your data export is ready to download.",
      heading: "Your data is ready",
      paragraphs: ["The export you asked for is ready: your games, reviews, mistake bank, training history, coach chats, settings and profile in one ZIP file."],
      action: { label: "Download your data", path: i.url ?? "/settings/account?export=ready" },
      note: until ? `The download is available until ${until}.` : "The download is available for 7 days.",
      unsubscribeUrl: null,
    }),
  };
}
