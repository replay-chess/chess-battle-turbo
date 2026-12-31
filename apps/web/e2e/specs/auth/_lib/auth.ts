// Shared steps of the P11 auth specs (phase-11 plan §12.3): open an auth page signed out with Clerk's testing token
// (bypasses bot protection on the development instance), wait for clerk-js, and the layout checks (one viewport at
// 80–150 % zoom, axe) run on the /dev/ui/p11 galleries.
import { mergeTests, type Page, type TestInfo } from "@playwright/test";
import { setupClerkTestingToken } from "@clerk/testing/playwright";
import { test as authTest, expect } from "../../../fixtures";
import { allowLocalhostDomainCookies } from "../../../fixtures/auth";
import { test as telemetryTest } from "../../../fixtures/telemetry";
import { expectNoAxeViolations } from "../../../devices/a11y";

/** The auth fixtures + the telemetry fixture (console guard, client and server sinks). */
export const test = mergeTests(authTest, telemetryTest);
export { expect };

/** The auth-prebuilt project serves /sign-in and /sign-up with the `auth-v3` switch off. */
export const isPrebuilt = (info: TestInfo) => info.project.name === "auth-prebuilt";

export async function openSignedOut(page: Page, url: string): Promise<void> {
  await allowLocalhostDomainCookies(page);
  await setupClerkTestingToken({ page });
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
}

export async function clerkLoaded(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded === true, null, { timeout: 60_000 });
}

/** Desktop 1440×900 at 80, 100, 125 and 150 % browser zoom (CSS px), and the base devices of plan §12.3. */
export const LOCK_VIEWPORTS = [
  { name: "1440@80", width: 1800, height: 1125 },
  { name: "1440@100", width: 1440, height: 900 },
  { name: "1440@125", width: 1152, height: 720 },
  { name: "1440@150", width: 960, height: 600 },
  { name: "ipadL", width: 1180, height: 820 },
  { name: "ipadP", width: 820, height: 1180 },
  { name: "ipadP@150", width: 547, height: 787 },
  { name: "iphone", width: 393, height: 852 },
  { name: "android", width: 412, height: 915 },
] as const;

/** The document never scrolls (the form column scrolls inside itself as the fallback); no horizontal scroll. */
export async function expectLocked(page: Page, label: string): Promise<void> {
  const m = await page.evaluate(() => ({
    sh: document.documentElement.scrollHeight,
    ih: innerHeight,
    sw: document.documentElement.scrollWidth,
    iw: innerWidth,
  }));
  expect(m.sh, `${label}: page height`).toBeLessThanOrEqual(m.ih);
  expect(m.sw, `${label}: page width`).toBeLessThanOrEqual(m.iw);
}

/** On the desktop split, the aside board is fully inside the viewport. */
export async function expectAsideBoardInView(page: Page, label: string): Promise<void> {
  const box = await page.locator(".auth-aside [data-testid=auth-board]").boundingBox();
  if (!box) return; // phone / iPad portrait: no aside
  const vp = page.viewportSize()!;
  expect(box.y, `${label}: board top`).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height, `${label}: board bottom`).toBeLessThanOrEqual(vp.height + 1);
}

/** Galleries for the layout and axe checks: each state renders with no Clerk call. */
export async function checkGalleryStates(page: Page, screen: string, states: readonly string[]): Promise<void> {
  for (const vp of LOCK_VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const state of states) {
      await page.goto(`/dev/ui/p11/${screen}?state=${state}`, { waitUntil: "domcontentloaded", timeout: 90_000 });
      await expect(page.locator("form.auth-form")).toBeVisible();
      await expectLocked(page, `${screen}/${state} ${vp.name}`);
      await expectAsideBoardInView(page, `${screen}/${state} ${vp.name}`);
    }
  }
}

export async function checkGalleryAxe(page: Page, screen: string, states: readonly string[]): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const state of states) {
    await page.goto(`/dev/ui/p11/${screen}?state=${state}`, { waitUntil: "domcontentloaded", timeout: 90_000 });
    await expect(page.locator("form.auth-form")).toBeVisible();
    for (const theme of ["light", "dark"] as const) await expectNoAxeViolations(page, { include: ".auth", theme });
  }
}

/**
 * Holds Clerk's answer to the next POST matching `url` (Clerk's Frontend API is an outside party) until `release()`, so
 * a transient state (loading, sending, saving, verifying) can be read before the real answer arrives. Only the timing
 * changes: the request still reaches Clerk unchanged.
 */
export async function holdClerkPost(page: Page, url: string | RegExp): Promise<{ release: () => void; seen: Promise<void> }> {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let seenResolve!: () => void;
  const seen = new Promise<void>((r) => (seenResolve = r));
  let once = false;
  await page.route(url, async (route) => {
    if (route.request().method() === "POST" && !once) {
      once = true;
      seenResolve();
      await held;
    }
    await route.continue();
  });
  return { release, seen };
}

/** A FAPI error answer (cross-origin: the CORS headers clerk-js needs to read it). */
export function fapiError(origin: string, status: number, code: string, message: string) {
  return {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
    },
    body: JSON.stringify({ errors: [{ code, message, long_message: message }] }),
  };
}
