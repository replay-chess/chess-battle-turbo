// The puzzle runner after the browser's Back (fix-r9 item 3; staging c2ef30cd: on /train/puzzles?theme=kingsideAttack&n=3
// a failed puzzle (wrong move, Solution, Again), then the sidebar's Weakness Profile, then Back: the runner showed the
// session as first loaded, "Rating 1743 · Streak 5" and puzzle 1 unanswered, though the server had 1728 / streak 0,
// for 10 s+; 5 of 5 cycles). Back must show where the session really is: the next puzzle, the answered rating, the
// streak. Forward to the profile and Back again: the same. The bank drill gets the same check.
// Data: the leased `weak-member` persona (its puzzle rating, the CC0 puzzle shards) and `bank-member` (4 due cards).
import type { Page } from "@playwright/test";
import { currentItem, DEVICES, expect, grade, itemOf, itemsById, sessionPayload, showSolution, test, waitForSession, wrongMove, playUci, solveItem } from "../weakness/_lib/weakness";

test.use({ ...DEVICES["desktop-1440"], timezoneId: "UTC" });

const isAttempt = (r: import("@playwright/test").Response) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/train/attempts";
const ratingText = (page: Page) => page.getByTestId("trainer-rating").first().innerText();

async function viaSidebarAndBack(page: Page, runnerUrl: string): Promise<void> {
  await page.locator('a[href^="/train/weakness"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/train\/weakness(\?|$)/, { timeout: 60_000 });
  await page.goBack();
  await expect(page).toHaveURL(runnerUrl, { timeout: 30_000 });
}

test("puzzles: a failed puzzle graded Again, the sidebar's profile, Back: the runner is where the session is", { tag: ["@p5", "@local-only"] }, async ({ page, weak }) => {
  test.setTimeout(300_000);
  await weak("weak-member");
  await page.goto("/train/puzzles?theme=kingsideAttack&n=3");
  const ref = await waitForSession(page);
  const runnerUrl = page.url();
  const items = itemsById(await sessionPayload(page.request, ref));
  const first = await currentItem(page);
  const before = await ratingText(page);

  // Fail it: a wrong move, the solution, Again.
  const answered = page.waitForResponse(isAttempt, { timeout: 60_000 });
  await playUci(page, wrongMove(itemOf(items, first)));
  await showSolution(page);
  await grade(page, "again");
  await answered;
  const second = await currentItem(page);
  expect(second, "the runner moved on").not.toBe(first);
  await expect.poll(() => ratingText(page), { timeout: 30_000 }).not.toBe(before);
  const after = await ratingText(page);

  for (let cycle = 0; cycle < 3; cycle++) {
    await viaSidebarAndBack(page, runnerUrl);
    await expect(page.getByTestId("trainer-board")).toHaveAttribute("data-item", second, { timeout: 30_000 });
    expect(await ratingText(page), `cycle ${cycle + 1}: the rating the grade answered`).toBe(after);
  }
  // Solving the current puzzle after Back still counts once (one attempt for it).
  const solved = page.waitForResponse(isAttempt, { timeout: 60_000 });
  await solveItem(page, itemOf(items, second));
  await grade(page, "good");
  const body = (await (await solved).json()) as { data: { results: { itemId?: string; status: string }[] } };
  expect(body.data.results.every((r) => r.status !== "conflict"), JSON.stringify(body.data.results)).toBe(true);
});

test("bank drill: Back after leaving mid-session shows the card it was on", { tag: ["@p5", "@local-only"] }, async ({ page, persona }) => {
  test.setTimeout(300_000);
  await persona("bank-member");
  await page.goto("/train/bank/session", { waitUntil: "domcontentloaded", timeout: 180_000 });
  const ref = await waitForSession(page);
  const runnerUrl = page.url();
  const items = itemsById(await sessionPayload(page.request, ref));
  const first = await currentItem(page);
  const answered = page.waitForResponse(isAttempt, { timeout: 60_000 });
  await solveItem(page, itemOf(items, first));
  await grade(page, "good");
  await answered;
  const second = await currentItem(page);
  expect(second).not.toBe(first);
  await viaSidebarAndBack(page, runnerUrl);
  await expect(page.getByTestId("trainer-board")).toHaveAttribute("data-item", second, { timeout: 30_000 });
});

// fix-r11 item 1 (staging 380c3cda, intermittent, 2 runs): from the Weakness Profile's week plan ("Kingside attack
// puzzles at …"), Show Solution and Again, the sidebar's Weakness Profile, then Back / Forward: on the second Back the
// browser stayed on /train/weakness (and the next Forward too). Five Back/Forward cycles after a grade, the URL each
// time; the history length and entries are logged at every step.
test("from the profile's plan: a graded puzzle, the profile, then 5 Back/Forward cycles land on the right page each time", { tag: ["@p5", "@local-only"] }, async ({ page, weak }) => {
  test.setTimeout(300_000);
  await weak("weak-member");
  const steps: string[] = [];
  const log = async (label: string) => {
    const h = await page.evaluate(() => ({ len: history.length, url: location.pathname + location.search, na: !!(history.state as { __NA?: boolean } | null)?.__NA }));
    steps.push(`${label}: len=${h.len} ${h.url}${h.na ? "" : " (no __NA)"}`);
  };
  if (process.env.E2E_WEAK_TRACE === "1") {
    // Every history write with its caller, and every popstate (diagnostics).
    page.on("console", (m) => {
      if (m.text().startsWith("HIST ")) console.log(m.text().slice(0, 1500));
    });
    await page.addInitScript(() => {
      for (const k of ["pushState", "replaceState"] as const) {
        const orig = history[k].bind(history);
        history[k] = function (state: unknown, unused: string, url?: string | URL | null) {
          console.log(`HIST ${k} ${String(url)} na=${!!(state as { __NA?: boolean } | null)?.__NA} from=${(new Error().stack ?? "").split("\n").slice(2, 9).join(" < ")}`);
          return orig(state, unused, url);
        } as History["pushState"];
      }
      addEventListener("popstate", () => console.log(`HIST popstate ${location.pathname}${location.search}`));
      const t0 = Date.now();
      const wrap = () => {
        const r = (window as unknown as { next?: { router?: Record<string, (...a: unknown[]) => unknown> } }).next?.router;
        if (!r || (r as { __w?: boolean }).__w) return;
        (r as { __w?: boolean }).__w = true;
        for (const k of ["push", "replace", "refresh", "back", "forward"]) {
          const o = r[k]?.bind(r);
          if (!o) continue;
          r[k] = (...a: unknown[]) => {
            console.log(`HIST router.${k} ${JSON.stringify(a[0] ?? "")} at=${Date.now() - t0} from=${(new Error().stack ?? "").split("\n").slice(2, 8).join(" < ")}`);
            return o(...a);
          };
        }
      };
      setInterval(wrap, 50);
      const of = window.fetch.bind(window);
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const h = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        if (h.get("rsc") === "1") console.log(`HIST rsc ${String(input instanceof Request ? input.url : input).replace(location.origin, "")} at=${Date.now() - t0} state-tree=${h.get("next-router-state-tree") ? "y" : "n"}`);
        return of(input, init);
      };
    });
  }
  await page.goto("/train/weakness");
  await log("profile");
  const plan = page.getByTestId("weakness-week-plan").getByRole("link", { name: /puzzles at/i }).first();
  await expect(plan).toBeVisible({ timeout: 60_000 });
  await plan.click();
  const ref = await waitForSession(page);
  await log("runner");
  const items = itemsById(await sessionPayload(page.request, ref));
  const first = await currentItem(page);
  void items;
  const answered = page.waitForResponse(isAttempt, { timeout: 60_000 });
  // As the tester did: More → Show Solution, then Again.
  await page.locator('[data-testid="trainer-menu"]:visible').first().click();
  await page.getByRole("menuitem", { name: /show solution/i }).click();
  await grade(page, "again");
  await answered;
  const second = await currentItem(page);
  expect(second).not.toBe(first);
  // E2E_WEAK_FAST=1: the tester's pace (no settling between the steps).
  const fast = process.env.E2E_WEAK_FAST === "1";
  const slow = Number(process.env.E2E_WEAK_WAIT ?? 0); // E2E_WEAK_WAIT=<ms>: a slower pace (a person reading)
  const settle = (ms: number) => (fast ? Promise.resolve() : page.waitForTimeout(Math.max(ms, slow)));
  await settle(1_500); // the attempt batch's answer and the profile refresh land
  await log("graded");
  const runnerUrl = page.url();
  const clickedAt = Date.now();
  await page.locator('a[href^="/train/weakness"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/train\/weakness(\?|$)/, { timeout: 60_000 });
  await settle(1_500);
  await log("sidebar profile");
  try {
    for (let cycle = 1; cycle <= 5; cycle++) {
      await page.goBack();
      await expect(page, `cycle ${cycle}: Back to the runner`).toHaveURL(runnerUrl, { timeout: 15_000 });
      await expect(page.getByTestId("trainer-board")).toBeVisible({ timeout: 30_000 });
      // The first time, stay past the 8 s the shell's navigation watchdog watched the profile's navigation (the cause):
      // the runner must still be the page.
      if (cycle === 1 && !fast) await page.waitForTimeout(Math.max(0, clickedAt + 9_000 - Date.now()));
      else await settle(800);
      await log(`back ${cycle}`);
      expect(page.url(), `cycle ${cycle}: still on the runner after Back`).toBe(runnerUrl);
      await page.goForward();
      await expect(page, `cycle ${cycle}: Forward to the profile`).toHaveURL(/\/train\/weakness(\?|$)/, { timeout: 15_000 });
      await settle(800);
      await log(`forward ${cycle}`);
      expect(page.url(), `cycle ${cycle}: still on the profile after Forward`).toMatch(/\/train\/weakness(\?|$)/);
    }
  } finally {
    console.log(`WEAK-BACK ${steps.join(" | ")}`);
  }
});
