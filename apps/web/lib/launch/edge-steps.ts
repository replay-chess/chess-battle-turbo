// The order of the launch-edge rules in middleware.ts (phase-13 plan §7.1: "… 3 prelaunch → 4 tombstone …", §11.3; QA
// package). Pure, so the order is unit-tested (edge-steps.test.ts) and the middleware block only dispatches:
//   - on the pre-launch host, every non-open request meets the gate first: a legacy path answers the same 404 as any
//     other path to a viewer who is not allowed, so the lane reveals nothing (no 410 oracle before sign-in). After the
//     gate let a viewer in, the Clerk handler answers a legacy path with the 410 and still refuses a cookie-authenticated
//     cross-site API mutation (P1 step 4, which the lane would otherwise skip: it enters the Clerk handler before it);
//   - on every other host a legacy path answers 410 at once, before Clerk.
import { isLegacyTombstone, LEGACY_TOMBSTONES } from "./legacy-tombstones";
import { prelaunchStep } from "./prelaunch-gate";

type Env = Readonly<Record<string, string | undefined>>;

/** The first launch-edge decision, before Clerk: `gate` (pre-launch host, session needed), `tombstone`, or `continue`. */
export type LaunchEdgeEntry = "gate" | "tombstone" | "continue";

export function launchEdgeEntry(
  host: Parameters<typeof prelaunchStep>[0],
  pathname: string,
  env: Env,
  tombstones: readonly string[] = LEGACY_TOMBSTONES,
  headers?: Pick<Headers, "get">,
): LaunchEdgeEntry {
  if (prelaunchStep(host, pathname, env) === "check") return "gate";
  return isLegacyTombstone(pathname, tombstones, headers) ? "tombstone" : "continue";
}
