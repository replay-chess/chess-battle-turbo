// TOU-4b `DELETE /api/tournaments/{slug}/participants/me` (phase-12 plan §7.2, §7.8): leave a tournament before it
// starts. One transaction: the conditional DELETE (LOBBY only), −1 participant (never below 0; the join counter is not
// decremented, so join orders stay unique), the member's reminder skipped. 204, also when the viewer was not in
// (deleting twice is 204); 409 `already_started` during the arena (it has no withdraw: stop searching instead).
// After the commit: `tournament:player_left` to the room, the list and snapshot purges.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { leaveTournament } from "@repo/domain/tournaments/join";
import { tournamentsV3EnvGate, tournamentsV3Gate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { purgeTournamentCdn, purgeTournamentPages, refusalError, tournamentTx } from "@/lib/data/tournaments";
import { emitPlayerLeft } from "@/lib/realtime/tournament-emit";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const DELETE = route({ ...tournamentsEndpoints.leave, envGate: tournamentsV3EnvGate, gate: tournamentsV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const slug = ctx.params.slug;
  const out = await leaveTournament(await tournamentTx(), { slug, userId: viewer.id, userRef: viewer.ref, now: ctx.now });
  if (out.kind === "refused") throw refusalError(out.refusal);
  if (out.kind === "left") {
    const tags = purgeTournamentPages(slug, ["list", "detail"]);
    ctx.after(async () => {
      await emitPlayerLeft(slug, { playerRef: viewer.ref, count: out.count, at: Date.now() });
      await purgeTournamentCdn(tags);
    });
  }
  return undefined;
});
