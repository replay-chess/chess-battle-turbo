// CHL-3 `POST /api/challenges/{code}/accept` (phase-09 plan §7.1, §7.5, §8.9 "Accept use case", §10.2). Member only
// (402 otherwise). One interactive transaction creates the FRIEND game (@repo/domain/play acceptChallenge); naturally
// idempotent: the accepter's repeat answers 200 with the same gameRef. 409 conflict (already_started + gameRef,
// own_link, already_in_game + gameRef), 410 gone (expired, cancelled, declined, creator_unavailable), 404.
// After a new accept: `challenge:accepted` to the creator's user room (internalFetch, kid web), the cached projection
// purged (`challenge:<code>`), and the server events `challenge_accepted` and `game_created`.
import { playEndpoints } from "@repo/contracts/http/registry";
// The domain modules directly, not the `server-only` area entry (the tsx route walkers load this file too).
import { acceptChallenge } from "@repo/domain/play/acceptChallenge";
import { route } from "@/lib/api/route";
import { capturePlayServerEvent, challengeDeps, emitChallengeEvent, purgeChallenge, toApiError } from "@/lib/data/challenges";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const POST = route(playEndpoints.challengeAccept, async (ctx) => {
  const viewer = ctx.viewer!;
  const code = ctx.params.code;
  try {
    const out = await acceptChallenge(
      { $transaction: (fn, options) => prisma.$transaction((tx) => fn(rawDb(tx)), options) },
      { code, me: { id: viewer.id, name: viewer.user.name }, now: ctx.now },
      challengeDeps(),
    );
    if (!out.replayed) {
      purgeChallenge(ctx, code);
      ctx.after(async () => {
        await emitChallengeEvent({ event: "challenge:accepted", code, creatorRef: out.creatorRef, byName: viewer.user.name, gameRef: out.gameRef });
        const pool = out.pool ? (out.pool.toLowerCase() as "bullet" | "blitz" | "rapid") : null;
        await capturePlayServerEvent(
          "challenge_accepted",
          { ms_since_created: Math.min(out.msSinceCreated, 86_400_000), rated: out.rated, start_from: out.startFrom, signed_up_from_link: out.signedUpFromLink },
          viewer.ref,
        );
        await capturePlayServerEvent("game_created", { mode: "friend", rated: out.rated, pool, source: "challenge" }, viewer.ref);
      });
    }
    return { gameRef: out.gameRef, you: out.you, rated: out.rated };
  } catch (err) {
    throw toApiError(err);
  }
});
