// Marketing-page events (phase-11 plan §10.1, S5-S9; TST X6): about, blog, help and contact. Client events,
// consent-gated (D6). Closed property sets: slugs and ids of published content only (never query text, never what a
// visitor typed), lengths and counts as numbers.
import { z } from "zod";

/** A published blog post or category slug, a help answer / topic id, a heading anchor. */
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const contentId = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
/** A snake-case CTA id from the page's own constant list. */
const ctaId = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const count = (max = 1000) => z.number().int().min(0).max(max);

export const BLOG_READ_DEPTHS = [25, 50, 75, 100] as const;
export const HELP_CONTACT_FROM = ["no_results", "still_stuck"] as const;
/** Contact topics (CT http/contact ContactTopic); `none` when the page opened without `?topic=`. */
export const CONTACT_TOPIC_PARAMS = ["billing", "importing", "coach", "bug", "other", "none"] as const;
export const CONTACT_EVENT_TOPICS = ["billing", "importing", "coach", "bug", "other"] as const;
/** What became of a stored message's support copy (apps/web lib/support/contact.server.ts DeliveryResult). */
export const CONTACT_DELIVERIES = ["sent", "failed", "deferred", "skipped"] as const;
/** The API error code of a failed send (`@repo/contracts/http/codes`), or `network`. */
const errorCode = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);

export const marketingClientEvents = {
  about_viewed: z.object({}).strict(),
  about_cta_clicked: z.object({ cta: ctaId }).strict(),
  /** `category` = a category slug, or `all` on the index. */
  blog_index_viewed: z.object({ category: slug }).strict(),
  blog_category_clicked: z.object({ category: slug }).strict(),
  blog_post_card_clicked: z.object({ slug, position: count(200) }).strict(),
  blog_post_viewed: z.object({ slug, category: slug }).strict(),
  /** 25 % of readers are sampled. */
  blog_read_depth: z.object({ slug, pct: z.union([z.literal(25), z.literal(50), z.literal(75), z.literal(100)]) }).strict(),
  blog_toc_clicked: z.object({ slug, heading_id: slug }).strict(),
  blog_rail_cta_clicked: z.object({ slug, signed_in: z.boolean(), target: z.enum(["trial", "play"]) }).strict(),
  blog_related_clicked: z.object({ from: slug, to: slug }).strict(),
  help_viewed: z.object({}).strict(),
  help_topic_selected: z.object({ topic: contentId }).strict(),
  /** Debounced 1 s; the query length only, never the text. */
  help_searched: z.object({ q_len: count(200), results: count(200) }).strict(),
  help_no_results: z.object({ q_len: count(200) }).strict(),
  help_answer_opened: z.object({ answer_id: contentId }).strict(),
  help_contact_clicked: z.object({ from: z.enum(HELP_CONTACT_FROM) }).strict(),
  contact_viewed: z.object({ topic_param: z.enum(CONTACT_TOPIC_PARAMS) }).strict(),
  /** On the 202. */
  contact_submitted: z.object({ topic: z.enum(CONTACT_EVENT_TOPICS), signed_in: z.boolean() }).strict(),
  contact_failed: z.object({ code: errorCode }).strict(),
} as const;

/** Server events (posthog-node in `after()`). */
export const marketingServerEvents = {
  /**
   * fix-r28: POST /api/contact stored a message (not a replay, not spam). The topic only; never the text.
   * fix-r29: `delivery` is what became of the support copy in the same request: `sent`; `failed` (the mail provider
   * refused or timed out; the cron retries it); `deferred` (the day's send budget is spent); `skipped` (another sender
   * had the row). The form answers 202 for a stored message whatever the delivery, so without it a failed send
   * looked like a delivered one.
   */
  contact_received: z.object({ topic: z.enum(CONTACT_EVENT_TOPICS), signed_in: z.boolean(), delivery: z.enum(CONTACT_DELIVERIES) }).strict(),
} as const;

export const marketingEvents = { ...marketingClientEvents, ...marketingServerEvents } as const;
