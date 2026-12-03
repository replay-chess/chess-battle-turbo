// MEMBERSHIP_PAUSE_EDGE (phase-10 plan §7.8, §8.4 D6; priority PAUSE_EDGE, dedupe pause:<userId>:<edge>:<date>): the
// start (at `pausedFrom`) and end (at `pausedUntil` + 6 h) edges of a member's pause window. The work itself (Clerk
// claims, `entitlement:changed {cause}`, the provider read at the end) needs web-held secrets, so the job calls the
// web's INT-P2 route (`POST /api/internal/billing/pause-edge`, signed `wk`, jobs/account/web-call.ts) and ends DONE with
// its answer `{ state }`. A pause cancelled before its start answers the current state and changes nothing; a member
// who no longer exists ends DONE `{ skipped: "no_user" }`. Failures retry on the runner's ladder (5 attempts).
import { ACCOUNT_INTERNAL_PATHS } from "@repo/contracts/internal/account";
import { stmt } from "../../db/client";
import { doneStatement, lockGuardStatement } from "../../queue/outcome";
import type { JobHandler } from "../types";
import type { AccountDeps } from "./deps";
import { callWeb } from "./web-call";

export function pauseEdgeHandler(deps: AccountDeps): JobHandler<"MEMBERSHIP_PAUSE_EDGE"> {
  return {
    kind: "MEMBERSHIP_PAUSE_EDGE",
    async run(ctx) {
      const { userId, edge } = ctx.payload;
      const rows = await ctx.db.query<{ ref: string }>(stmt(`SELECT "referenceId" AS ref FROM users WHERE id = $1::bigint`, [userId]));
      const ref = rows[0]?.ref;
      if (!ref) {
        await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), doneStatement(ctx.job.id, ctx.me, { skipped: "no_user" })]);
        return "done";
      }
      const { data } = await callWeb<{ state: string }>(deps, ACCOUNT_INTERNAL_PATHS.pauseEdge, { v: 1, userRef: ref, edge }, ctx.signal);
      await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), doneStatement(ctx.job.id, ctx.me, { edge, state: data?.state ?? null })]);
      ctx.log.info("pause edge applied", { jobId: ctx.job.id, edge, state: data?.state ?? null });
      return "done";
    },
  };
}
