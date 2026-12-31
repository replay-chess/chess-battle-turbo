// Phase 11 feedback endpoint (phase-11 plan §7.1 A5, §7.3 A5). Handler: app/api/feedback/route.ts (WP-D).
import { defineEndpoint } from "../endpoint";
import { FEEDBACK_MAX_BODY_BYTES, FeedbackRequest } from "../feedback";

export const feedbackEndpoints = {
  /** A5. Forwards the text to Sentry user feedback server-side; 204. No DB row. */
  create: defineEndpoint({
    id: "feedback.create",
    method: "POST",
    path: "/api/feedback",
    auth: "optional",
    class: "X",
    cache: "no-store",
    rateLimit: { bucket: "feedback-burst", limit: 3, windowSec: 60, by: "user+ip", store: "burst" },
    body: FeedbackRequest,
    status: 204,
    maxBodyBytes: FEEDBACK_MAX_BODY_BYTES,
    summary: "Sends an error report from the 500 page to Sentry",
  }),
} as const;
