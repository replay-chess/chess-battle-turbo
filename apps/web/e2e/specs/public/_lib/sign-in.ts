// Sign-in for the v3 public-site specs (WP-A). The shared fixture `signIn()` (e2e/fixtures/auth.ts) opens `/` and waits
// for `window.Clerk`; on a v3 build `/` is the static landing, which loads no Clerk at all (plan D2), so it would wait
// forever. This helper does the same ticket sign-in from `/pricing`, a v3 page that mounts Clerk (its layout's
// AppProviders). The fixture fix (open a page that mounts Clerk) is requested from the fixture's owner in the WP-A
// hand-back (handbacks/WP-A-auth-fixture.patch); once applied, these specs can call `signIn()` again.
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import type { Page } from "@playwright/test";
import { allowLocalhostDomainCookies, ensureViewer } from "../../../fixtures/auth";

export async function signInViaPricing(page: Page, email: string): Promise<void> {
  await allowLocalhostDomainCookies(page);
  await setupClerkTestingToken({ page });
  await page.goto("/pricing", { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.waitForFunction(() => (window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded === true, null, {
    timeout: 90_000,
  });
  await clerk.signIn({ page, emailAddress: email });
  const viewer = await ensureViewer(page);
  // Let the page settle (Clerk's post-sign-in work, the island's first viewer read) before the spec navigates on:
  // leaving mid-request aborts the next goto on a busy `next dev` ("net::ERR_ABORTED; frame was detached").
  await page.waitForLoadState("load");
  await page.waitForTimeout(1_000);
  if (!viewer.onboarded) throw new Error(`${email} is not onboarded on this database (the e2e global setup restores the letter users)`);
}
