// CHL-4 `POST /api/challenges/{code}/decline` (phase-09 plan §7.1, §8.9; owner decision D3 default). Needs a session
// only (declining changes nothing for the invitee). The link stays OPEN for someone else; the creator hears
// `challenge:declined` through `/internal/emit` (kid web, dedupe key `chl:<code>:challenge:declined`) after the
// response. A repeat is 204. 409 own_link / already_started; 410 gone; 404.
import { playEndpoints } from "@repo/contracts/http/registry";
// The domain modules directly, not the `server-only` area entry (the tsx route walkers load this file too).
import { declineChallenge } from "@repo/domain/play/declineChallenge";
import { route } from "@/lib/api/route";
import { emitChallengeEvent, toApiError } from "@/lib/data/challenges";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const POST = route(playEndpoints.challengeDecline, async (ctx) => {
  const viewer = ctx.viewer!;
  const code = ctx.params.code;
  try {
    const out = await declineChallenge(rawDb(prisma), { code, me: viewer.id });
    ctx.after(() => emitChallengeEvent({ event: "challenge:declined", code, creatorRef: out.creatorRef, byName: viewer.user.name }));
    return undefined;
  } catch (err) {
    throw toApiError(err);
  }
});
