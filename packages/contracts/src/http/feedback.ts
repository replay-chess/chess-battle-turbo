// Error feedback (phase-11 plan §7.1 A5, §7.3 A5). The 500 page's "Report" fallback when the Sentry widget cannot
// load: `POST /api/feedback` forwards the text to Sentry user feedback server-side and answers 204. No DB row.
import { z } from "zod";

export const FEEDBACK_MESSAGE_MAX = 2000;
/** Body limit of POST /api/feedback. */
export const FEEDBACK_MAX_BODY_BYTES = 8192;

export const FeedbackRequest = z.object({
  /** The Sentry event id of the error the visitor saw (32 lowercase hex characters). */
  eventId: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  message: z.string().trim().max(FEEDBACK_MESSAGE_MAX).default(""),
  path: z.string().startsWith("/").max(200),
});
export type FeedbackRequest = z.infer<typeof FeedbackRequest>;
