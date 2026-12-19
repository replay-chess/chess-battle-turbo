// INT-11b `POST /api/internal/tournaments/{slug}/finalize` (phase-12 plan §7.4, §8.7, D12-12): freezes the standings
// inline (≤ 256 rows): COMPLETED, `finalRank` in the D12-13 order with the display-name snapshot, the FinalStandingsV1
// document. Guarded by `finalizedAt IS NULL`: a second call returns the stored result. Not `forced`: 409 `not_finished`
// before `endsAt`. Socket-signed (kid `ws`). After the commit: purges, audit `tournament.finalized`, the podium
// MILESTONES_EVALUATE jobs (P10, then the worker kick), PostHog `tournament_finalized` and `tournament_finished` per player.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { finalizeTournament } from "@repo/domain/tournaments/lifecycle";
import { route } from "@/lib/api/route";
import { requireSocketSignature } from "@/lib/auth/internal-socket";
import { purgeTournamentPages, refusalError, tournamentTx } from "@/lib/data/tournaments";
import { afterFinalize, FINALIZE_PURGE } from "@/lib/services/tournament-lifecycle";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route(tournamentsEndpoints.internalFinalize, async (ctx) => {
  requireSocketSignature(ctx.req, ctx.body);
  const out = await finalizeTournament(await tournamentTx(), { slug: ctx.params.slug, now: ctx.now, forced: ctx.body.forced });
  if (out.kind === "refused") throw refusalError(out.refusal);
  if (out.kind === "finalized") {
    purgeTournamentPages(out.tournament.slug, FINALIZE_PURGE);
    ctx.after(() => afterFinalize(out, { requestId: ctx.requestId, now: ctx.now, forced: ctx.body.forced, actor: "SYSTEM", push: false }));
  }
  return { finalVersion: out.finalVersion, podium: out.podium };
});
