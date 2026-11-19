// axe on every P8 page in both themes, and the keyboard-only runs of S1, S7 and S11 (phase-08 plan §12.3 "Device ×
// zoom suite" `a11y.spec.ts`; P1's helper e2e/devices/a11y.ts). @p8
//
// The UI projects (ui-desktop, ui-iphone, ui-android, ui-ipad) at 100 %. The public pages are read signed out over the
// real catalogue; the member screens (S3 game, S7 lesson) are their demo routes (/dev/ui/learn/*: the real components
// over real catalogue rows, no session), so axe sees the same DOM a member does without a sign-in per project. S8 and
// the member states of S11 are covered by the functional specs' axe checks (e2e/specs/learn/*, signed in). The S7
// keyboard run is a leased member on the real lesson (its keys start a run, which writes LRN-2).
// Titles are `a11y learn <id> <theme>` so a run can --grep them.
import { expectNoAxeViolations } from "../a11y";
import { expect, test, waitForStable } from "../helpers";

const PAGES: { id: string; path: string; ready: string }[] = [
  { id: "S1 positions", path: "/legends/positions", ready: "positions-list" },
  { id: "S2 position", path: "/legends/positions/kasparov-topalov-1999", ready: "position-title" },
  { id: "S2 not found", path: "/legends/positions/no-such-position-1999", ready: "mkt-nav" },
  { id: "S5 legends", path: "/legends", ready: "legends-grid" },
  { id: "S6 legend", path: "/legends/paul-morphy", ready: "legend-positions" },
  { id: "S9 openings", path: "/openings", ready: "openings-page" },
  { id: "S9 family", path: "/openings/eco/c", ready: "openings-page" },
  { id: "S10 stepper", path: "/openings/italian-game", ready: "opening-title" },
  { id: "S11 guide", path: "/learn/openings", ready: "openings-guide" },
  { id: "S11 drill", path: "/learn/openings/drill/italian-game", ready: "drill-panel" },
  { id: "S12 guide", path: "/learn/legends", ready: "guide-steps" },
  { id: "S1 loading demo", path: "/dev/ui/learn/catalogue?state=loading", ready: "positions-loading-board" },
  { id: "S1 error demo", path: "/dev/ui/learn/catalogue?state=error", ready: "positions-error" },
  { id: "S1 empty demo", path: "/dev/ui/learn/catalogue?state=empty", ready: "positions-empty" },
  { id: "S3 study demo", path: "/dev/ui/learn/game?state=study", ready: "learn-demo" },
  { id: "S3 your move demo", path: "/dev/ui/learn/game?state=your_move", ready: "learn-demo" },
  { id: "S3 over demo", path: "/dev/ui/learn/game?state=over_checkmate_win", ready: "learn-demo" },
  { id: "S7 narrating demo", path: "/dev/ui/learn/lesson?state=narrating", ready: "lesson-player" },
  { id: "S7 guess demo", path: "/dev/ui/learn/lesson?state=guess", ready: "lesson-player" },
];

for (const { id, path, ready } of PAGES) {
  for (const theme of ["light", "dark"] as const) {
    test(`a11y learn ${id} ${theme} @p8`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByTestId(ready).first()).toBeAttached({ timeout: 30_000 });
      await waitForStable(page);
      await expectNoAxeViolations(page, { theme });
    });
  }
}

test("keyboard S1: the positions listbox moves with ↑/↓ and Enter opens the selected position @p8", async ({ page }) => {
  await page.goto("/legends/positions");
  await waitForStable(page);
  const list = page.getByTestId("positions-list");
  await expect(list).toBeVisible();
  const selected = page.getByTestId("positions-selected-title");
  const first = await selected.textContent();
  // Keyboard only: Tab into the listbox (it holds one tab stop), then the arrows.
  for (let i = 0; i < 40 && !(await list.evaluate((el) => el.contains(document.activeElement))); i++) await page.keyboard.press("Tab");
  expect(await list.evaluate((el) => el.contains(document.activeElement)), "the listbox is reachable with Tab").toBe(true);
  // WCAG 2.4.7: focus entering the list is visible (the selected row's style alone is the same with or without focus).
  // The ring fades in (the kit's outline transition), so poll the settled value.
  const ring = () => list.evaluate((el) => {
    const s = getComputedStyle(el);
    return s.outlineStyle === "none" ? 0 : parseFloat(s.outlineWidth);
  });
  await expect.poll(ring, { message: "the listbox shows a 2 px focus ring" }).toBeGreaterThanOrEqual(2);
  await page.keyboard.press("ArrowDown");
  await expect(selected).not.toHaveText(first ?? "");
  await expect(page).toHaveURL(/[?&]p=/);
  await page.keyboard.press("ArrowUp");
  await expect(selected).toHaveText(first ?? "");
});

// The leased persona is shared with the functional learn specs and the one-viewport device spec (CT X4,
// fixtures/lease.ts): the leasing test runs in its own serial describe, as every file that leases `learn-fresh` does.
test.describe("keyboard S7 (leased persona)", () => {
  test.describe.configure({ mode: "serial" });
  test("keyboard S7: Space plays, ←/→ step, H hints, S shows, all without a pointer @p8", async ({ page }, testInfo) => {
    // Single-key shortcuts follow the shell's gate: a fine pointer (LessonPlayer header). The touch projects use the buttons.
    test.skip(testInfo.project.name !== "ui-desktop", "single-key shortcuts need a fine pointer (ui-desktop)");
    test.setTimeout(180_000);
    // A member on the real lesson (the keys start a run, and a run writes LRN-2 as the member: a demo visitor's write
    // would answer 401 and send the page to sign-in). A pool user leased to `learn-fresh`: no progress yet.
    const { clerkSetup } = await import("@clerk/testing/playwright");
    await clerkSetup();
    const { refreshSessionClaims, signIn } = await import("../../fixtures/auth");
    const { leasePersona } = await import("../../fixtures/lease");
    const { poolEmail, poolSlot } = await import("../../fixtures/users");
    await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
    await leasePersona("learn-fresh", testInfo);
    await refreshSessionClaims(page);
    await page.goto("/learn/lessons/morphy-opera-game?from=legend");
    const player = page.getByTestId("lesson-player");
    await expect(player).toBeVisible({ timeout: 60_000 });
    await waitForStable(page);
    const ply = async () => Number(await player.getAttribute("data-ply"));
    // Space toggles autoplay: on (data-playing set), then off again. The intro is many plies before the first checkpoint.
    await expect(player).toHaveAttribute("data-phase", "watch");
    await expect(player).not.toHaveAttribute("data-playing", "");
    await page.keyboard.press(" ");
    await expect(player, "Space starts the autoplay").toHaveAttribute("data-playing", "");
    await page.keyboard.press(" ");
    await expect(player, "Space pauses it").not.toHaveAttribute("data-playing", "");
    // → steps forward and never skips a guess: it stops at the first checkpoint.
    for (let i = 0; i < 40 && (await player.getAttribute("data-phase")) !== "guess"; i++) await page.keyboard.press("ArrowRight");
    await expect(player).toHaveAttribute("data-phase", "guess");
    const atGuess = await ply();
    // H takes the hint: the Hint control is spent (a second hint is not offered) and the run counts it.
    const hint = page.getByTestId("lesson-hint");
    await expect(hint).toBeEnabled();
    await page.keyboard.press("h");
    await expect(hint, "H took the hint").toBeDisabled();
    await expect(player, "a hint does not leave the guess").toHaveAttribute("data-phase", "guess");
    // S shows the legend's move: the checkpoint ply is played and the player leaves the guess.
    await page.keyboard.press("s");
    await expect.poll(async () => player.getAttribute("data-phase")).not.toBe("guess");
    await expect.poll(ply, "Show me played the legend's move").toBeGreaterThan(atGuess);
    // Show me resumes the autoplay; Space pauses it (or, if it already stopped at the next guess, changes nothing).
    await page.keyboard.press(" ");
    await expect(player).not.toHaveAttribute("data-playing", "");
    // ← steps back exactly one ply.
    const before = await ply();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(ply).toBe(before - 1);
    await expect(page).toHaveURL(/\/learn\/lessons\/morphy-opera-game/);
  });
});

test("keyboard S11: the drill's controls are reachable and work with Enter, with a visible focus @p8", async ({ page }, testInfo) => {
  // WebKit's Tab skips buttons unless Safari's "Press Tab to highlight each item" is on (a browser setting, not the page).
  test.skip(testInfo.project.use.browserName === "webkit", "WebKit's default Tab order skips buttons");
  await page.goto("/learn/openings/drill/italian-game");
  await expect(page.getByTestId("drill-panel").filter({ visible: true }).first()).toBeVisible();
  await waitForStable(page);
  const hint = page.getByTestId("drill-hint").filter({ visible: true }).first();
  for (let i = 0; i < 60 && !(await hint.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(hint, "Tab reaches the drill's Show the Move").toBeFocused();
  const outline = await hint.evaluate((el) => {
    const cs = getComputedStyle(el);
    return cs.outlineStyle !== "none" || cs.boxShadow !== "none";
  });
  expect(outline, "the focused control shows a focus ring").toBe(true);
  await page.keyboard.press("Enter");
  // Show the Move draws the expected move's arrow on the board (the Italian Game's first White move, e2→e4).
  await expect(page.locator('[data-testid="drill-board"] [data-arrow="e2e4"]').first()).toBeAttached();
});
