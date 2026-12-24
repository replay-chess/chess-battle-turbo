// CO-1 GET /api/coach/context (phase-07 plan §5.1, §7.2, §9.2; D20): the ply-free coach context of a game (or the
// general thread) and the viewer's fair-use quota. `ply` adds the per-ply view of that ply (tests, /dev), `view=1` the
// one the page opens at (a client that does not render `/coach`, native 08 B3). A game the viewer did
// not play, an unknown game, or the `coach` flag off → 404. The viewer's own game still in progress → 200 with
// `analysis.status: "none"`, no analysis facts and `plyView: null` (D12: the screen shows `not_ready`, plan §12.5
// coach-live-game-guard; CO-3 answers 409 `analysis_not_done`). No-store; ≤ 4 statements (lib/coach/context.server.ts).
import { coachEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { assertCoachEnabled, coachEnabled, getCoachContext } from "@/lib/coach/context.server";
import { coachSpan } from "@/lib/coach/telemetry.server";

export const dynamic = "force-dynamic";

export const GET = route({ ...coachEndpoints.context, gate: coachEnabled }, async (ctx) => {
  const viewer = ctx.viewer!;
  const flags = await assertCoachEnabled(viewer);
  const q = ctx.query;
  const context = await coachSpan("coach.context", { scope: q.scope }, () =>
    getCoachContext(viewer, { scope: q.scope, gameRef: q.gameRef, ply: q.ply, view: q.view === "1", explain: q.explain === "1" }, { now: ctx.now, flags }),
  );
  if (!context) throw new ApiError("not_found");
  return context;
});
