// ME-7 `PATCH /api/me/username` (phase-10 plan §7.1, §7.3, §8.6): changes the caller's username in one transaction
// (cooldown 30 days → 403 `cooldown` with `until`; a race on the key → 409 `username_taken`; reserved / invalid → 400).
// The old handle redirects (`/@old` → 308) and stays reserved for 90 days. `no-store`; `account-danger` 5 / h durable.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { accountV3Gate } from "@/lib/services/profile";
import { changeUsername } from "@/lib/services/username";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const PATCH = route({ ...accountEndpoints.meUsernameUpdate, gate: accountV3Gate }, async (ctx) =>
  changeUsername(ctx.viewer!, ctx.body.username, { now: ctx.now, requestId: ctx.requestId, after: ctx.after }),
);
