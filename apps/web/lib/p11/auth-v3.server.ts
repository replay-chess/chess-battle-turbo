// The runtime auth kill switch `auth-v3` (phase-11 plan D15, §7.4 step 4; interface check R0.1). Server only.
//
// `getOps().flags.auth_custom_flows` (Edge Config store `replay-ops`, read through lib/system/ops.ts with its adaptive
// memo; env/`OPS_OVERRIDE` fallbacks there). Default **false** when Edge Config has no value: the auth pages then
// render today's prebuilt <SignIn>/<SignUp>. Only the already-dynamic auth pages call it (app/(auth)/sign-in,
// app/(auth)/sign-up), never a static page and never middleware.
//
// Kept apart from ./switches.ts (the three build-time switches) so that file stays importable from client code:
// lib/system/ops.ts reads Edge Config and the notice contracts, which must never reach a client chunk.
import "server-only";
import { getOps } from "@/lib/system/ops";

/** True when the custom Clerk flows (lib/auth/clerk-flows.ts) serve /sign-in and /sign-up. */
export async function authCustomFlows(): Promise<boolean> {
  const ops = await getOps();
  return ops.flags.auth_custom_flows === true;
}
