// CO-3 POST /api/coach/messages (phase-07 plan §7.2–§7.4, D2, D19): asks the coach and streams the verified answer as
// server-sent events (route() `sse` tier: `text/event-stream`, `no-cache, no-transform`, `X-Accel-Buffering: no`).
// Pre-stream failures are JSON envelopes (401, 402, 400, 413, 404, 403 `ai_permission_required` for the native apps, 409 `conflict`/`in_flight`, 422 `illegal_moves`,
// 429 `rate_limited`/`fair_use_limit`); after that, one SSE response with exactly one terminal frame. The pipeline is
// lib/coach/ask.server.ts. `vercel.json` gives this function `supportsCancellation` (a closed tab aborts the model)
// and `maxDuration` 60 s (the answer's own hard stop is 45 s).
import { coachEndpoints } from "@repo/contracts/http/registry";
import { coachEnabled } from "@/lib/coach/context.server";
import { route } from "@/lib/api/route";
import { assertAiPermission } from "@/lib/coach/ai-permission.server";
import { askDeps, handleAsk } from "@/lib/coach/ask.server";
import { coachBurstRateLimit } from "@/lib/coach/limits.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = route({ ...coachEndpoints.ask, rateLimit: coachBurstRateLimit(), gate: coachEnabled }, async (ctx) => {
  await assertAiPermission(ctx);
  return handleAsk({ req: ctx.req, viewer: ctx.viewer!, now: ctx.now, requestId: ctx.requestId, after: ctx.after }, ctx.body, askDeps());
});
