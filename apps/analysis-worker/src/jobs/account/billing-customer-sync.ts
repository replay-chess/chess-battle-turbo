// BILLING_CUSTOMER_SYNC (priority ACCOUNT_SYNC; phase-10 plan §7.5 Clerk `user.updated`, §7.8; dedupe billingcust:<userId>):
// the retry of a failed email push to the payment provider's customer. The provider key lives on the web, so the job
// calls INT-P3 (`POST /api/internal/billing/customer-sync`, signed `wk`, jobs/account/web-call.ts) and ends DONE with
// `{ status: "done" | "skipped" }`. Provider-neutral. The same handler runs a row of the retired kind
// RETIRED_CUSTOMER_SYNC left queued by an older build (contracts RETIRED_JOB_KINDS): same payload, same web call. A member
// who no longer exists ends DONE `{ skipped: "no_user" }`; failures retry (5 attempts).
import { ACCOUNT_INTERNAL_PATHS } from "@repo/contracts/internal/account";
import { stmt } from "../../db/client";
import { doneStatement, lockGuardStatement } from "../../queue/outcome";
import type { JobHandler } from "../types";
import type { AccountDeps } from "./deps";
import { callWeb } from "./web-call";

type SyncKind = "BILLING_CUSTOMER_SYNC" | "RETIRED_CUSTOMER_SYNC";

export function accountSyncHandler<K extends SyncKind = "BILLING_CUSTOMER_SYNC">(deps: AccountDeps, kind: K = "BILLING_CUSTOMER_SYNC" as K): JobHandler<K> {
  return {
    kind,
    async run(ctx) {
      const rows = await ctx.db.query<{ ref: string }>(stmt(`SELECT "referenceId" AS ref FROM users WHERE id = $1::bigint`, [ctx.payload.userId]));
      const ref = rows[0]?.ref;
      if (!ref) {
        await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), doneStatement(ctx.job.id, ctx.me, { skipped: "no_user" })]);
        return "done";
      }
      const { data } = await callWeb<{ status: string }>(deps, ACCOUNT_INTERNAL_PATHS.customerSync, { v: 1, userRef: ref }, ctx.signal);
      await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), doneStatement(ctx.job.id, ctx.me, { status: data?.status ?? null })]);
      return "done";
    },
  };
}
