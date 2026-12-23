// INT-P2 `POST /api/internal/billing/pause-edge` (phase-10 plan §7.1, §7.8, §8.4 "Edges"): the worker's
// MEMBERSHIP_PAUSE_EDGE job calls this at `pausedFrom` (start) and `pausedUntil + 6 h` (end), signed with its own HMAC
// key (kid `wk`, lib/auth/internal-worker.ts). Start: Clerk claims (entitled false, paused true; route deps'
// `syncClaims` seam), `entitlement:changed {cause:"pause_start"}`, the provider's pause under PAUSE_MODE=provider. End:
// when no renewal webhook cleared the window, the provider read + apply (BIL-15's path), the window cleared, claims,
// `pause_end`. A window already cancelled or cleared answers the current state and changes nothing (idempotent).
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { requireWorkerSignature } from "@/lib/auth/internal-worker";
import { actionDeps, applyPauseEdge } from "@/lib/billing/membership-actions.server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const POST = route(accountEndpoints.internalPauseEdge, async (ctx) => {
  requireWorkerSignature(ctx.req, ctx.body);
  // An internal hop: not counted against the members' provider-call budget (security review M4).
  return applyPauseEdge(ctx.body.userRef, ctx.body.edge, await actionDeps(ctx.now, { budget: false }));
});
