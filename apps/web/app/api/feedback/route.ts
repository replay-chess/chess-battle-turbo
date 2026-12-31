// A5 · POST /api/feedback (phase-11 plan §7.1 A5, §7.3 A5, §10.3; owner WP-D). The 500 page's "Report" fallback when
// the browser's Sentry SDK is not available: the text goes to Sentry user feedback server-side, linked to the event the
// visitor saw; 204. No database row (the limiter's bucket only). `optional` auth: signed-out marketing visitors hit
// 500s too; a signed-in reporter is named by their reference id, never by email. Limited to 3 a minute per user + IP
// (`feedback-burst`). Without a DSN (local, CI) Sentry is a no-op and the answer is still 204.
import { feedbackEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { behindSwitch } from "@/lib/p11/api-gate";
import { withSentry } from "@/lib/sentry/lazy";

export const dynamic = "force-dynamic";

/** Sentry's feedback needs some text; an empty report still links the event. */
const EMPTY_REPORT_MESSAGE = "(no message)";

export const POST = behindSwitch(
  "publicV3",
  route(feedbackEndpoints.create, async ({ body, viewer }) => {
    withSentry((Sentry) =>
      Sentry.captureFeedback({
        message: body.message || EMPTY_REPORT_MESSAGE,
        ...(body.eventId ? { associatedEventId: body.eventId } : {}),
        url: body.path,
        ...(viewer ? { name: viewer.ref } : {}),
        source: "error_page",
      }),
    );
    return new Response(null, { status: 204 });
  }),
);
