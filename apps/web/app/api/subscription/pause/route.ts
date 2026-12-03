// BIL-12 `POST /api/subscription/pause` (phase-10 plan §7.1, §8.4, D6): `{months: 1}` with a required Idempotency-Key
// (a replay answers the stored body). PAUSE_MODE `defer` (default): the provider's next charge moves to the end of the
// pause; `provider`: the start edge pauses at the provider; `off`: 409. The window and both MEMBERSHIP_PAUSE_EDGE jobs
// are written in one transaction. 409 `trial_active | already_cancelling | already_paused | paused_recently |
// not_active`, 402 `payment_update_required` while past due. 404 while `account-v3` is off (a new route).
import { accountEndpoints } from "@repo/contracts/http/registry";
import type { MembershipActionData } from "@repo/contracts/http/billing";
import { IDEMPOTENCY_REPLAYED_HEADER, readIdempotencyKey, requestHash, withIdempotency } from "@/lib/api/idempotency";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { actionDeps, pauseMembership } from "@/lib/billing/membership-actions.server";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const POST = route({ ...accountEndpoints.subscriptionPause, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const key = readIdempotencyKey(ctx.req.headers, { required: true })!;
  const deps = await actionDeps(ctx.now);
  const [{ prisma }, { rawDb }] = await Promise.all([import("@/lib/prisma"), import("@/lib/games/snapshot.server")]);
  const out = await withIdempotency<MembershipActionData>(
    rawDb(prisma),
    { userId: viewer.id, key, route: accountEndpoints.subscriptionPause.id, hash: requestHash(ctx.body), now: ctx.now },
    async () => ({ status: 200, body: await pauseMembership(viewer, ctx.body.months, deps) }),
  );
  return respondWith(out.body, out.replayed ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } } : {});
});
