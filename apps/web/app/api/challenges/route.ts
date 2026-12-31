// CHL-1 `POST /api/challenges` (phase-09 plan §7.1, §7.5, §8.9): a member creates a friend challenge link. Member only
// (402 otherwise, route()); `Idempotency-Key` (UUID v4) required: a replay answers the stored 201 with
// `Idempotent-Replayed: true`, the same key with another body is 422 idempotency_key_reused, one still running is 409
// in_flight; a key whose link is no longer OPEN (cancelled, accepted, declined, expired) is never replayed: the press is
// new, so a new link is made (fix-r5 F1). Burst limit `challenge-create` 10 / 60 s (registry); the durable 50-a-day cap and the 6th-open-link
// auto-cancel are counted from the rows inside the create statement (@repo/domain/play createChallenge). Flag
// `play-hub-v3`: 404 while off for the creator (lib/data/challenges challengeCreateEnabledFor).
// fix-r7: `rematchOf` (a finished FRIEND / ONLINE game of the creator) tells that game's opponent (`challenge:invited`).
import { playEndpoints } from "@repo/contracts/http/registry";
// The domain modules directly, not the `server-only` area entry (the tsx route walkers load this file too).
import { createChallenge } from "@repo/domain/play/createChallenge";
import { IDEMPOTENCY_REPLAYED_HEADER, readIdempotencyKey, requestHash, withIdempotency } from "@/lib/api/idempotency";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { ApiError } from "@/lib/api/api-error";
import { capturePlayServerEvent, challengeCreateEnabledFor, challengeDeps, emitChallengeInvited, toApiError } from "@/lib/data/challenges";
import { rawDb, rawTransaction } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { appOrigin } from "@/lib/site-url";

export const dynamic = "force-dynamic";

export const POST = route(playEndpoints.challengeCreate, async (ctx) => {
  const viewer = ctx.viewer!;
  if (!(await challengeCreateEnabledFor(viewer))) throw new ApiError("not_found");
  const key = readIdempotencyKey(ctx.req.headers, { required: true })!;
  const db = rawDb(prisma);
  const out = await withIdempotency(
    db,
    { userId: viewer.id, key, route: playEndpoints.challengeCreate.id, hash: requestHash(ctx.body), now: ctx.now },
    async () => {
      try {
        const created = await createChallenge(db, { creatorId: viewer.id, body: ctx.body }, {
          ...challengeDeps(),
          origin: appOrigin(),
          transaction: rawTransaction(prisma),
        });
        return { status: 201, body: created.data };
      } catch (err) {
        throw toApiError(err);
      }
    },
    {
      replayable: async (body) =>
        (await prisma.challenge.findUnique({ where: { code: body.code }, select: { status: true } }))?.status === "OPEN",
    },
  );
  // fix-r7: a new challenge from a finished game's result card ("New Challenge with <name>") reaches that game's
  // opponent: `challenge:invited` to their user room after the response (never on a replay; never between blocks).
  const rematchOf = ctx.body.rematchOf;
  if (rematchOf && !out.replayed) {
    ctx.after(() => emitChallengeInvited({ creatorId: viewer.id, gameRef: rematchOf, code: out.body.code, fromName: viewer.user.name, tc: ctx.body.tc }));
  }
  // fix-r28: `challenge_created_server`, the server-side count of challenge links (the client's `challenge_created`
  // needs analytics consent). Once per link: never on a replayed key. `rated` is the stored value (the server may
  // have downgraded the request to casual).
  if (!out.replayed) {
    const rated = out.body.challenge.rated;
    ctx.after(() => capturePlayServerEvent("challenge_created_server", { tc: ctx.body.tc, rated }, viewer.ref));
  }
  return respondWith(out.body, {
    status: 201,
    location: `/api/challenges/${out.body.code}`,
    ...(out.replayed ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } } : {}),
  });
});
