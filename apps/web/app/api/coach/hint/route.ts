// CO-6 POST /api/coach/hint (phase-07 plan §5.7, §8.12; AP-37): the wording of a practice / trainer hint. Template text
// (level 1 and 2); with `coach-hint-llm`, the text model rewords level 2 and the wording is served only when it passes
// the verifier, and only while the viewer is inside their fair-use caps (the same quota read as CO-3: a capped member or
// trialist gets the template, never a 429, so the hint keeps working) and the breaker is clear. Reuse comes from the Next data cache, never from a `max-age` header (no-store tier). An invalid FEN →
// 422 `illegal_position`; a best move that is not legal in it → 422 `illegal_moves`.
import { coachEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { aiPermissionMissing } from "@/lib/coach/ai-permission.server";
import { coachBreaker } from "@/lib/coach/breaker.server";
import { assertCoachEnabled, coachEnabled } from "@/lib/coach/context.server";
import { chargeHint, hintTelemetry, serveHint } from "@/lib/coach/hint.server";
import { loadQuota } from "@/lib/coach/quota.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const POST = route({ ...coachEndpoints.hint, gate: coachEnabled }, async (ctx) => {
  const viewer = ctx.viewer!;
  const flags = await assertCoachEnabled(viewer);
  // Without the member's permission (native apps, docs/native R16) the hint keeps its template text.
  const wantsLlm = flags["coach-hint-llm"] === true && ctx.body.level === 2 && !(await aiPermissionMissing(ctx));
  const [breaker, quota] = wantsLlm ? await Promise.all([coachBreaker.state(ctx.now), loadQuota(rawDb(prisma), viewer, ctx.now)]) : [null, null];
  const started = performance.now();
  const served = await serveHint(ctx.body, { llm: wantsLlm && breaker?.tripped !== true && !quota?.reached });
  const ms = performance.now() - started;
  ctx.after(async () => {
    await hintTelemetry(viewer, ctx.body.level, served, ms, breaker);
    if (served.call) await chargeHint(viewer, served.call, ctx.now);
  });
  return served.response;
});
