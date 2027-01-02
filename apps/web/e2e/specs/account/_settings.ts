// Shared helpers of the Settings specs (phase-10 plan §12.5 settings rows). The `account-v3` flag is on in every P10
// e2e env (playwright.config.ts `withP4Flags`); the members are pool users leased to P10 personas (fixtures/lease.ts),
// never shared letters (these specs change preferences).
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { parseSocketIoFrame } from "../review/_lib/socket-frames";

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

/**
 * Tracks the page's socket from now on; the returned wait resolves once the socket of the page's latest document has
 * joined the member's user room. The server sends `session:hello` right after the join (apps/web-socket
 * src/app.ts), and only a socket in the room hears `prefs:updated`: a preference another device saves before
 * that reaches this page at its next load, by design (lib/prefs/sync.ts). The limit covers a refused handshake: the specs
 * of this step share a few members, who reach the server's 20 handshakes a minute; the page then tries again until it
 * is let in (lib/realtime/connection.ts retryRefused).
 */
export function watchUserRoom(page: Page): () => Promise<void> {
  let joined = false;
  let doc = 0;
  page.on("request", (r) => {
    if (!r.isNavigationRequest() || r.frame() !== page.mainFrame()) return;
    doc++;
    joined = false;
  });
  page.on("websocket", (ws) => {
    const mine = doc;
    ws.on("framereceived", ({ payload }) => {
      if (mine === doc && typeof payload === "string" && parseSocketIoFrame(payload)?.event === "session:hello") joined = true;
    });
  });
  return () => expect.poll(() => joined, { timeout: 90_000, message: "the page's socket joined the user room (session:hello)" }).toBe(true);
}
