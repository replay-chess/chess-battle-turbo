// INT-P1 `POST /api/internal/account-purge/{deletionId}/{step}` (phase-10 plan §7.1, §8.12): the purge steps that need
// a web-held secret — `billing_cancel` and `billing_customer_delete` (the payment provider's credentials; a retired
// provider's subscription answers `retired_provider`, security review H1) and `clerk_delete` (Clerk's secret key;
// recorded instead of called outside a Vercel dev/production deployment). Called by the worker's
// ACCOUNT_PURGE, signed with its own key (kid `wk`, lib/auth/internal-worker.ts). Idempotent by the stored step state;
// on success the step's state is written here (and its secret column nulled); a provider failure answers 502
// `upstream_unavailable` and writes nothing (the worker records the attempt and retries as a future-dated row).
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { requireWorkerSignature } from "@/lib/auth/internal-worker";
import { runWebPurgeStep } from "@/lib/services/account-deletion";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const POST = route(accountEndpoints.internalAccountPurge, async (ctx) => {
  requireWorkerSignature(ctx.req, ctx.body);
  return runWebPurgeStep(ctx.params.deletionId, ctx.params.step, { now: ctx.now });
});
