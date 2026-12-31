// CO-6 POST /api/coach/hint (phase-07 plan §5.7, §8.12; AP-37): the wording of a practice / trainer hint. Template text
// (level 1 and 2); with `coach-hint-llm`, the text model rewords level 2 and the wording is served only when it passes
// the verifier, and only while the viewer is inside their fair-use caps (the same quota read as CO-3: a capped member or
// trialist gets the template, never a 429, so the hint keeps working) and the breaker is clear. Reuse comes from the Next data cache, never from a `max-age` header (no-store tier). An invalid FEN →
// 422 `illegal_position`; a best move that is not legal in it → 422 `illegal_moves`.
import { coachEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { coachBreaker } from "@/lib/coach/breaker.server";
import { assertCoachEnabled, coachEnabled } from "@/lib/coach/context.server";
import { chargeHint, hintTelemetry, serveHint } from "@/lib/coach/hint.server";
import { sendCoachTrace, startCoachTrace } from "@/lib/coach/langfuse.server";
import { loadQuota } from "@/lib/coach/quota.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const POST = route({ ...coachEndpoints.hint, gate: coachEnabled }, async (ctx) => {
  const viewer = ctx.viewer!;
  const flags = await assertCoachEnabled(viewer);
  const wantsLlm = flags["coach-hint-llm"] === true && ctx.body.level === 2;
  const [breaker, quota] = wantsLlm ? await Promise.all([coachBreaker.state(ctx.now), loadQuota(rawDb(prisma), viewer, ctx.now)]) : [null, null];
  const llm = wantsLlm && breaker?.tripped !== true && !quota?.reached;
  // Langfuse (lib/coach/langfuse.server.ts): only a hint the text model is asked to word; null unless the keys are set.
  const trace = llm
    ? startCoachTrace({
        name: "coach-hint",
        tags: ["coach-hint"],
        userId: viewer.ref,
        flatten: true,
        input: { fen: ctx.body.fen, bestUci: ctx.body.bestUci, level: ctx.body.level },
        metadata: { request_id: ctx.requestId.slice(0, 64) },
      })
    : null;
  const started = performance.now();
  const served = await serveHint(ctx.body, { llm, trace });
  const ms = performance.now() - started;
  ctx.after(async () => {
    await hintTelemetry(viewer, ctx.body.level, served, ms, breaker);
    if (served.call) await chargeHint(viewer, served.call, ctx.now);
  });
  if (trace) {
    ctx.after(() =>
      sendCoachTrace(trace, { output: { text: served.response.text, verified: served.response.verified }, metadata: { source: served.source, cached: served.cached, verified: served.response.verified } }),
    );
  }
  return served.response;
});
