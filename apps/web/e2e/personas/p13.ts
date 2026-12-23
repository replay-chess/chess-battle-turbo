// Phase 13 actors for e2e (phase-13 plan §11.3, §11.6, §12.2 authorisation rows for the launch-edge rules; QA package).
//
// Phase 13 leases no persona, resets nothing and creates NO Clerk user (the development instance is shared with the
// other builds and the staging site; never provision-test-users, never pool users 17–24). The launch-edge matrix uses:
//   - anonymous: no session;
//   - the allow-listed viewer: shared member B, whose Clerk user id the launch-edge web server puts in
//     PRELAUNCH_ALLOWLIST at start (e2e/scripts/launch-edge-server.ts), as the owner lists the owner's and the smoke
//     account's ids on the `launch` Preview env (plan §7.9);
//   - the other member: shared member C, signed in but not on the list: the lane must answer 404 as to a stranger.
// The ADMIN role (the second way through the gate) is covered by the unit rows (test/authz/launch-edge.ts): no admin
// login exists on the shared instance, and making a shared user ADMIN would change Clerk metadata.
import { letterEmail } from "../fixtures/users";

/** No P13 persona: nothing is leased or reset (scripts/dev/personas.ts needs no P13 entry). */
export const P13_PERSONAS = {} as const;

/** The shared member whose Clerk user id is on the pre-launch allow-list of the launch-edge web server. */
export const PRELAUNCH_ALLOWED_LETTER = "B";
/** A shared member who is signed in but NOT on the allow-list. */
export const PRELAUNCH_OTHER_LETTER = "C";

/** The pre-launch host the gate guards (PRELAUNCH_HOST is unset in e2e, so the default applies). */
export const E2E_PRELAUNCH_HOST = "next.playchess.tech";
/** A production-like canonical host, for "the gate never runs there". */
export const E2E_CANONICAL_HOST = "www.playchess.tech";

/** The emails whose Clerk user ids form PRELAUNCH_ALLOWLIST for the launch-edge server. */
export function prelaunchAllowListEmails(env: NodeJS.ProcessEnv = process.env): string[] {
  return [letterEmail(PRELAUNCH_ALLOWED_LETTER, env)];
}
