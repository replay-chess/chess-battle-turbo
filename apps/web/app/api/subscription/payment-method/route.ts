// BIL-13 `POST /api/subscription/payment-method` (phase-10 plan §7.1, §7.3): a provider link where the member saves a
// new card, returning to `/settings/membership?payment=updated` on the billing return origin (BILLING_RETURN_ORIGIN, as
// the checkout; security review L9) (the page then makes one `POST /api/billing/refresh`).
// Idempotency-Key required. 404 `not_found {reason:"no_subscription"}`; 502 when the provider fails. 404 while
// `account-v3` is off (a new route).
import { accountEndpoints } from "@repo/contracts/http/registry";
import type { PaymentMethodData } from "@repo/contracts/http/billing";
import { IDEMPOTENCY_REPLAYED_HEADER, readIdempotencyKey, requestHash, withIdempotency } from "@/lib/api/idempotency";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { actionDeps, paymentMethodLink } from "@/lib/billing/membership-actions.server";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const POST = route({ ...accountEndpoints.subscriptionPaymentMethod, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const key = readIdempotencyKey(ctx.req.headers, { required: true })!;
  const deps = await actionDeps(ctx.now);
  const [{ prisma }, { rawDb }] = await Promise.all([import("@/lib/prisma"), import("@/lib/games/snapshot.server")]);
  const out = await withIdempotency<PaymentMethodData>(
    rawDb(prisma),
    { userId: viewer.id, key, route: accountEndpoints.subscriptionPaymentMethod.id, hash: requestHash(ctx.body ?? {}), now: ctx.now },
    async () => ({ status: 200, body: await paymentMethodLink(viewer, deps) }),
  );
  return respondWith(out.body, out.replayed ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } } : {});
});
