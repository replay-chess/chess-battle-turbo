// The help center as data (native 11 B14). Source: WEB/content/help.ts, with the App Store and Google Play answers of
// WEB/content/help-platform.ts; handler: WEB/app/api/help/route.ts.
import { z } from "zod";

/** Where the reader's app came from: billing answers name the store that charges them. */
export const HELP_PLATFORMS = ["web", "ios", "android"] as const;
export const HelpPlatform = z.enum(HELP_PLATFORMS);
export type HelpPlatform = z.infer<typeof HelpPlatform>;

export const HelpQuery = z.strictObject({ platform: HelpPlatform.default("web") });
export type HelpQuery = z.infer<typeof HelpQuery>;

export const HelpTopicView = z.object({ id: z.string().max(48), name: z.string().max(60), description: z.string().max(160) });
export type HelpTopicView = z.infer<typeof HelpTopicView>;

/** A path of this site: apps send it through their deep-link table. */
const HelpHref = z.string().startsWith("/").max(200);

export const HelpAnswerView = z.object({
  /** Also the anchor `#<id>` of `/help` and of the app's help screen. */
  id: z.string().max(48),
  topic: z.string().max(48),
  q: z.string().max(200),
  a: z.string().max(1200),
  links: z.array(z.object({ label: z.string().max(60), href: HelpHref })),
});
export type HelpAnswerView = z.infer<typeof HelpAnswerView>;

export const HelpPopularView = z.object({
  id: z.string().max(48),
  label: z.string().max(60),
  title: z.string().max(120),
  body: z.string().max(200),
  href: HelpHref,
  /** Where it goes for a signed-in reader, when that differs. */
  signedInHref: HelpHref.optional(),
});
export type HelpPopularView = z.infer<typeof HelpPopularView>;

/** `GET /api/help`: topics in display order, every answer in topic order, and the popular articles. */
export const HelpData = z.object({
  platform: HelpPlatform,
  topics: z.array(HelpTopicView),
  answers: z.array(HelpAnswerView),
  popular: z.array(HelpPopularView),
});
export type HelpData = z.infer<typeof HelpData>;
