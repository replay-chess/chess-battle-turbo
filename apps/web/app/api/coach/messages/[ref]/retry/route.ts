// CO-4 POST /api/coach/messages/{ref}/retry (phase-07 plan §7.2, §7.4 "CO-4 retry"): regenerates a FAILED, FALLBACK
// or ABORTED answer in place (same thread, same question, same coachMessageRef) and streams it like CO-3. A complete
// answer → 409 `conflict {reason: "already_completed"}`; an answer still streaming (or another stream of the member)
// → 409 `in_flight`; another member's or an unknown message → 404. Counted only when `done` closes a model answer.
import { coachEndpoints } from "@repo/contracts/http/registry";
import { coachEnabled } from "@/lib/coach/context.server";
import { route } from "@/lib/api/route";
import { assertAiPermission } from "@/lib/coach/ai-permission.server";
import { askDeps, handleRetry } from "@/lib/coach/ask.server";
import { coachBurstRateLimit } from "@/lib/coach/limits.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = route({ ...coachEndpoints.retry, rateLimit: coachBurstRateLimit(), gate: coachEnabled }, async (ctx) => {
  await assertAiPermission(ctx);
  return handleRetry({ req: ctx.req, viewer: ctx.viewer!, now: ctx.now, requestId: ctx.requestId, after: ctx.after }, ctx.params.ref, askDeps());
});
