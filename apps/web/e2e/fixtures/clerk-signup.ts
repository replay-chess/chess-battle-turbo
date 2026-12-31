// One switch for every e2e step that creates (or would complete the creation of) a Clerk user on the shared
// development instance: `freshUser` (checkout/activating.spec.ts), the stage-B auth steps (a verified sign-up), the
// legacy tournament helper. The instance is shared with the staging site and every parallel build, so a local run
// must never create users by accident: only E2E_ALLOW_SIGNUP=1 opens it (ci.yml and nightly.yml set it on their
// own throwaway-database e2e jobs). Specs that sign up carry the `@clerk-signup` tag; playwright.config.ts drops the
// tag in EVERY project (a project-level grepInvert would otherwise override the CLI's --grep-invert), and each spec
// also skips itself here, so neither a config edit nor an explicit spec path can bypass it.
import type { TestInfo } from "@playwright/test";

export const CLERK_SIGNUP_TAG = "@clerk-signup";
export const CLERK_SIGNUP_SKIP_REASON =
  "creates a Clerk user on the shared development instance: runs only with E2E_ALLOW_SIGNUP=1 (CI's throwaway jobs)";

export function clerkSignupAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.E2E_ALLOW_SIGNUP === "1";
}

/** Throws (never creates the user) unless E2E_ALLOW_SIGNUP=1. The last line of defence for helpers. */
export function assertClerkSignupAllowed(what: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!clerkSignupAllowed(env)) throw new Error(`${what} refused: ${CLERK_SIGNUP_SKIP_REASON}`);
}

/** Skips the running test (inside a test body or fixture) unless E2E_ALLOW_SIGNUP=1. */
export function skipUnlessClerkSignupAllowed(testInfo: Pick<TestInfo, "skip">, env: NodeJS.ProcessEnv = process.env): void {
  if (!clerkSignupAllowed(env)) testInfo.skip(true, CLERK_SIGNUP_SKIP_REASON);
}
