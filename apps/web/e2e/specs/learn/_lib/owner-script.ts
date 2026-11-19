// The owner test script walk (phase-08 plan §1.2): shared helpers of `owner-script-visitors.spec.ts` (signed out and
// user R) and `owner-script.spec.ts` (the member personas). Each row of §1.2 is one `test.step` named after it, with a
// screenshot per step: attached to the report, and written to $OWNER_SCRIPT_DIR when it is set (the build's review
// folder, never the repo). The walks are tagged `@owner-script` (playwright.config.ts: E2E_OWNER_SCRIPT=1, or
// =learn-off for owner-script-learn-off.spec.ts): they repeat what the per-screen specs prove, in the owner's order, and
// run on demand, never in the PR suite or nightly.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";

const DIR = process.env.OWNER_SCRIPT_DIR ?? "";

/**
 * One screenshot of the viewport, named `<device>-<row>-<what>.png`. Finite CSS animations are finished first (e.g. the
 * lesson's staggered stars), so the picture shows the state the step asserted.
 */
export async function shot(page: Page, testInfo: TestInfo, device: string, name: string): Promise<void> {
  const body = await page.screenshot({ animations: "disabled" });
  await testInfo.attach(`${device}-${name}`, { body, contentType: "image/png" });
  if (!DIR) return;
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path.join(DIR, `${device}-${name}.png`), body);
}

/** The visible copy of a test id (phones render some controls twice: a row and a `-bar`/`-phone` copy). */
export const visible = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true }).first();

/** The Italian Game's five White moves (the replies come by themselves). */
export const ITALIAN_USER_MOVES: [string, string][] = [
  ["e2", "e4"],
  ["g1", "f3"],
  ["f1", "c4"],
  ["c2", "c3"],
  ["d2", "d4"],
];

export async function drillMove(page: Page, from: string, to: string): Promise<void> {
  const board = page.getByTestId("drill-board").filter({ visible: true }).first();
  await board.locator(`[data-square="${from}"]`).click();
  await board.locator(`[data-square="${to}"]`).click();
}


/** The positions catalogue's Play CTA: in the selected-position panel, or in the bottom bar on phones (S1). */
export const positionsCta = (page: Page) =>
  page.locator('[data-testid="positions-cta"]:visible, [data-testid="positions-bar-cta"]:visible').first();
