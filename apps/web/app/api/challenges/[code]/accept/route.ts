// CHL-3 `POST /api/challenges/{code}/accept` (phase-09 plan §7.1, §7.5, §8.9 "Accept use case", §10.2). Member only
// (402 otherwise). One interactive transaction creates the FRIEND game (@repo/domain/play acceptChallenge); naturally
// idempotent: the accepter's repeat answers 200 with the same gameRef. 409 conflict (already_started + gameRef,
// own_link, already_in_game + gameRef), 410 gone (expired, cancelled, declined, creator_unavailable), 404.
// After a new accept: `challenge:accepted` to the creator's user room (internalFetch, kid web), `games:changed` to the
// accepter's (fix-r5 F7: their other tabs), the cached projection
// purged (`challenge:<code>`), and the server events `challenge_accepted` and `game_created`.
// P10 (phase-10 plan §7.4, §8.11): creator and accepter who block each other (either way) get 410 `creator_unavailable`
// (the block is never revealed), and the creator gets a CHALLENGE notification (push/email per their switches, only with
// `account-v3` on for the creator).
import { playEndpoints } from "@repo/contracts/http/registry";
// The domain modules directly, not the `server-only` area entry (the tsx route walkers load this file too).
import { acceptChallenge } from "@repo/domain/play/acceptChallenge";
import { route } from "@/lib/api/route";
import { ApiError } from "@/lib/api/api-error";
import { capturePlayServerEvent, challengeDeps, emitChallengeEvent, purgeChallenge, toApiError } from "@/lib/data/challenges";
import { challengeBlocked, notifyChallengeAccepted } from "@/lib/notify/producers.server";
import { emitGamesChanged } from "@/lib/games/complete-analysis.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { getFlags } from "@/lib/flags";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const POST = route(playEndpoints.challengeAccept, async (ctx) => {
  const viewer = ctx.viewer!;
  const code = ctx.params.code;
  // P10's block check only with account-v3 on for the accepter (verify-2 m11: no extra statement with the flag off).
  if ((await getFlags(viewer))["account-v3"] && (await challengeBlocked(prisma, code, viewer.id))) {
    throw new ApiError("gone", { details: { reason: "creator_unavailable" } });
  }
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
        // fix-r5 F7 (staging 2026-12-16 N3): the accepter's OWN other tabs (a hub opened before) hear the new live game
        // too: `games:changed {gameRef}`, the frame the hub's banner reads for every way a game starts.
        await emitGamesChanged([viewer.ref], out.gameRef);
        // P10 (plan §8.11; verify-1 M7): only a creator with no live socket is notified (one watching sees it live). The
        // socket is asked only after the producer's gate passed (the creator has account-v3).
        const creatorOnline = async () => {
          const { onlineUsers } = await import("@/lib/presence/online.server");
          return (await onlineUsers([out.creatorRef])).has(out.creatorRef);
        };
        await notifyChallengeAccepted(prisma, { creatorRef: out.creatorRef, byName: viewer.user.name, code, gameRef: out.gameRef, now: ctx.now, creatorOnline });
        const pool = out.pool ? (out.pool.toLowerCase() as "bullet" | "blitz" | "rapid") : null;
        await capturePlayServerEvent(
          "challenge_accepted",
          { ms_since_created: Math.min(out.msSinceCreated, 86_400_000), rated: out.rated, start_from: out.startFrom, signed_up_from_link: out.signedUpFromLink },
          viewer.ref,
        );
        await capturePlayServerEvent("game_created", { mode: "friend", rated: out.rated, pool, source: "challenge" }, viewer.ref);
        // fix-r28: the same acceptance under the link CREATOR's ref (`challenge_accepted` is the accepter's): "my
        // link was used" is the creator's step of the invite loop. A second event, not a `creator_ref` property: a
        // user id is never an event property (it would also tie two people together in one event).
        await capturePlayServerEvent(
          "challenge_link_accepted",
          { rated: out.rated, start_from: out.startFrom, ms_since_created: Math.min(out.msSinceCreated, 86_400_000) },
          out.creatorRef,
        );
      });
    }
    return { gameRef: out.gameRef, you: out.you, rated: out.rated };
  } catch (err) {
    throw toApiError(err);
  }
});
