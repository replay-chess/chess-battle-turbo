// INT-10 `POST /api/internal/tournaments/{slug}/pairings` (phase-12 plan §7.4, §8.2, §8.3, D12-1, D-H): the socket
// pairer's batch (1–8 pairs) becomes games in ONE transaction (@repo/domain/tournaments/pairing): the tournament row
// (ACTIVE, before `endsAt`), the participant rows locked by id, membership from the database with the web's
// `isEntitled()` (no provider call), no live game for either player, the slot's position, P2's `createLiveGame` with
// `tournamentPositionOrder` and `meta.clientPairId`. Each result is `{ ok: true, game: LiveGameRecordWire }` or a refusal
// code (`not_participant`, `in_game`, `ended`, `not_member`), in request order. Idempotent: a retry with the same
// `clientPairId` (or exactly this pair within 120 s) returns the existing game. Socket-signed (kid `ws`).
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { createPairings, toLiveGameWire } from "@repo/domain/tournaments/pairing";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { requireSocketSignature } from "@/lib/auth/internal-socket";
import { tournamentTx } from "@/lib/data/tournaments";
import { tournamentMemberRule } from "@/lib/services/tournament-membership";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route(tournamentsEndpoints.internalPairings, async (ctx) => {
  requireSocketSignature(ctx.req, ctx.body);
  const out = await createPairings(
    await tournamentTx(),
    { slug: ctx.params.slug, pairs: ctx.body.pairs, now: ctx.now },
    { isMember: tournamentMemberRule() },
  );
  if (out.kind === "not_found") throw new ApiError("not_found");
  return {
    results: out.results.map((r) =>
      r.ok ? { clientPairId: r.clientPairId, ok: true as const, game: toLiveGameWire(r.game) } : { clientPairId: r.clientPairId, ok: false as const, code: r.code },
    ),
  };
});
