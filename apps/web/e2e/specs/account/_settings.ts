// Shared helpers of the Settings specs (phase-10 plan §12.5 settings rows). The `account-v3` flag is on in every P10
// e2e env (playwright.config.ts `withP4Flags`); the members are pool users leased to P10 personas (fixtures/lease.ts),
// never shared letters (these specs change preferences).
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";

export const P10 = "@p10";

/** Opens a Settings route and waits for the shell (and its preferences root) to be interactive. */
export async function openSettings(page: Page, path = "/settings"): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("settings-shell")).toBeVisible({ timeout: 60_000 });
  // <PrefsRoot> marks <html data-prefs-ready> once THIS tab's synced store and its sibling-tab channel are live (the
  // rc_pv cookie it also writes is shared by every tab of the context, so it cannot tell a second tab is ready).
  await expect(page.locator("html")).toHaveAttribute("data-prefs-ready", "", { timeout: 30_000 });
  await expect.poll(async () => (await page.context().cookies()).some((c) => c.name === "rc_pv"), { timeout: 30_000 }).toBe(true);
}

/** The `<html>` attribute the preferences drive (lib/prefs/apply-css.ts). */
export function htmlAttr(page: Page, name: string): Promise<string | null> {
  return page.evaluate((n) => document.documentElement.getAttribute(n), name);
}

/** PATCH /api/me/preferences requests of a page (the sync engine's writes). */
export function recordPrefsRequests(page: Page): { method: string; url: string }[] {
  const out: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/me/preferences") out.push({ method: r.method(), url: r.url() });
  });
  return out;
}
