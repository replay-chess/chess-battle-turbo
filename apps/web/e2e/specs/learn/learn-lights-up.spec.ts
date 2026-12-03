// Phase 8 lights up the earlier phases' slots (phase-08 plan §12.3 `learn-lights-up.spec.ts`; §4 S13 L1–L9, S16).
// Real data on the shared stack: P8 personas `learn-fresh` and `learn-caughtup-fork`, P5's `outbox` (three due
// positions, graded through the runner), member A's P3 legend game (Compare), P4's `onboarding-plan` (the trial
// started through the mock checkout and the signed webhook), the Opera Game lesson built and published by J7, and
// `learn-v3` on (`withP4Flags`). No published lesson is tagged `fork` (owner content), so the fork slots show the Opera
// Game under the fallback wording.
//
//   L1 + L2  /train: plan step 3 "Legend lesson: Morphy's Opera Game", the "Legend lessons · Morphy 0 of 1" row → the lesson
//   L7       ⌘K "morphy" → /legends/paul-morphy (CAT-1 on slugs)
//   L6       /home (new member): Play the Opera Game → /play/legend/opera-game?entry=home → the study phase
//   L4       caught-up bank (fork focus): "Legend lesson" · "Morphy's Opera Game · 4 min" → ?from=bank (C-06)
//   L3       a graded bank session's summary → "Legend lesson: …Morphy's Opera Game" → ?from=summary (C-05, E60)
//   L8       Compare with the legend → Another Position → /legends/positions
//   L9       onboarding Done → Play Your First Legend Position → /play/legend/kasparov-topalov-1999?entry=onboarding
//   S16      the weakness rows' lesson links (C-07): only once P6 is merged (`@p6-merged`; P6 is not in this base)
// With `learn-v3` off every slot is absent: lib/train/slots/slots.int.test.ts (payloads) and the flags-off project.
import { existsSync } from "node:fs";
import path from "node:path";
import { refreshSessionClaims } from "../../fixtures/auth";
import { poolSlot } from "../../fixtures/users";
import { sendDodoWebhook, trialSubscription } from "../../fixtures/dodo-webhook";
import { clickReady, expectStep, gotoStep, stage, test as onbTest, tid } from "../onboarding/_lib/p04";
import {
  DEVICES,
  expect,
  forbidSolutions,
  gotoOk,
  itemsById,
  openSummary,
  poolUserEmail,
  serverClock,
  sessionPayload,
  solveAndGradeAll,
  test,
  waitForSession,
} from "../train/_lib/train";

const SLUG = "morphy-opera-game";
const LESSON_URL = new RegExp(`/learn/lessons/${SLUG}\\?from=`);
/** The Opera Game lesson's card line: "Morphy's Opera Game" (J7's title, 240 s → 4 min). */
const GAME = "Morphy's Opera Game";
/** Tuesday 2026-11-10 12:00 UTC: after the caught-up persona's 08:00 release (as P5's bank-states spec). */
const AT = new Date("2026-11-10T12:00:00Z");
/** P6's weakness page, present once Phase 6 is merged. */
const P6_MERGED = existsSync(path.join(process.cwd(), "app/(app)/train/weakness/page.tsx"));

test.describe.configure({ mode: "serial" });
test.use({ ...DEVICES["desktop-1440"], timezoneId: "UTC", serviceWorkers: "block" });

test.describe("learn lights up", { tag: ["@p8", "@local-only"] }, () => {
  test("L1 + L2: the Train hub's lesson step and Legend lessons row open the Opera Game lesson", async ({ page, persona }) => {
    test.setTimeout(240_000);
    await persona("learn-fresh");
    await refreshSessionClaims(page);
    await gotoOk(page, "/train");
    const steps = page.getByTestId("train-plan-steps");
    await expect(steps).toBeVisible({ timeout: 120_000 });
    const lessonStep = steps.locator(`a[href="/learn/lessons/${SLUG}?from=plan"]`);
    await expect(lessonStep).toHaveCount(1);
    await expect(lessonStep).toContainText(`Legend lesson: ${GAME}`);
    await expect(lessonStep).toContainText("~4 min");
    await expect(page.getByTestId("train-plan-step-3")).toContainText(`Legend lesson: ${GAME}`);
    await expect(page.getByTestId("train-plan-progress")).toHaveText(/\d of 3 done/);

    const row = page.getByTestId("train-all-lessons");
    await expect(row).toContainText("Legend lessons");
    await expect(row).toContainText("Morphy 0 of 1");
    await expect(row).toHaveAttribute("href", `/learn/lessons/${SLUG}?from=train`);
    await expect(page.getByTestId("train-all-openings"), "no opening card yet: the row is hidden").toHaveCount(0);

    await row.click();
    await page.waitForURL(LESSON_URL, { timeout: 120_000 });
    expect(new URL(page.url()).searchParams.get("from")).toBe("train");
    await expect(page.locator("[data-phase]").first()).toBeVisible({ timeout: 60_000 });

    await gotoOk(page, "/train");
    await steps.locator(`a[href="/learn/lessons/${SLUG}?from=plan"]`).click();
    await page.waitForURL(new RegExp(`/learn/lessons/${SLUG}\\?from=plan$`), { timeout: 120_000 });
  });

  test("L7: ⌘K 'morphy' → Paul Morphy on his slug", async ({ page, persona }) => {
    test.setTimeout(420_000);
    await persona("learn-fresh");
    await gotoOk(page, "/train");
    await expect(page.getByTestId("train-hub")).toBeVisible({ timeout: 120_000 });
    // The shortcut is bound once the shell has hydrated: retry it as P1's shell spec does (openLayer).
    const palette = page.getByTestId("command-palette");
    await expect(async () => {
      if (!(await palette.isVisible())) await page.keyboard.press("ControlOrMeta+K");
      await expect(palette).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
    await page.keyboard.type("morphy");
    const item = page.getByTestId("palette-item-legend-paul-morphy");
    await expect(item).toBeVisible({ timeout: 30_000 });
    await expect(item).toContainText("Paul Morphy");
    await item.click();
    // A member page → a public Learn page (another root layout): a full navigation, compiled on first use under `next dev`.
    await page.waitForURL(/\/legends\/paul-morphy$/, { timeout: 240_000, waitUntil: "commit" });
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Paul Morphy");
  });

  test("L6: a new member's Home → Play the Opera Game → the legend game's study phase", async ({ page, persona, telemetry }) => {
    test.setTimeout(240_000);
    await persona("learn-fresh");
    await refreshSessionClaims(page);
    await gotoOk(page, "/home");
    const cta = page.getByTestId("home-start-legend").filter({ visible: true }).first();
    await expect(cta).toHaveAttribute("href", "/play/legend/opera-game?entry=home", { timeout: 120_000 });
    await cta.click();
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
    await expect(page.getByTestId("legend-game-header")).toContainText("Morphy", { timeout: 120_000 });
    await expect(page.getByTestId("legend-game-header")).toContainText("game 1");
    // "With study": PLAY-1 granted the 30 s study phase for a new game from Home (S14). The card itself is on screen
    // only for those 30 server seconds, which a cold `next dev` compile of /game can outlast.
    await telemetry.expect("legend_practice_started", { slug: "opera-game", entry: "home", reason: "new", series_no: 1, study_s: 30 }, { count: 1, source: "server" });
  });

  test(
    "L4 (C-06): caught up on forks → 'Legend lesson' · Morphy's Opera Game → the lesson from the bank",
    { tag: ["@state:V3BankCaughtUp.caughtup_lesson"] },
    async ({ member, page, baseURL }, testInfo) => {
      test.setTimeout(300_000);
      await member(poolUserEmail(testInfo));
      const { resetPersona } = await import("../../../scripts/dev/personas");
      await resetPersona(String(poolSlot(testInfo.parallelIndex, 0)), "learn-caughtup-fork", { now: AT, log: () => undefined });
      await refreshSessionClaims(page);
      const clock = await serverClock(page, baseURL!);
      clock.set(AT);
      await gotoOk(page, "/train/bank");
      await expect(page.locator('[data-testid="train-bank"][data-state="caughtup"]')).toBeVisible({ timeout: 120_000 });
      await expect(page.getByTestId("bank-caughtup-puzzles")).toHaveText("Train Forks While You Wait");
      const card = page.getByTestId("lesson-card");
      await expect(card).toHaveCount(1);
      await expect(card).toHaveAttribute("data-variant", "caughtup");
      // Fork is not a theme of any published lesson: the fallback heading, never "on your top theme".
      await expect(card).toContainText("Legend lesson");
      await expect(card).not.toContainText("top theme");
      await expect(card).toContainText(`${GAME} · 4 min`);
      await expect(card).toHaveAttribute("href", `/learn/lessons/${SLUG}?from=bank`);
      const box = await card.boundingBox();
      expect(box?.height ?? 0, "touch target").toBeGreaterThanOrEqual(44);

      // The hub is done for today and still offers the Legend lessons row.
      await gotoOk(page, "/train");
      await expect(page.getByTestId("train-all-lessons")).toContainText("Morphy 0 of 1", { timeout: 120_000 });

      await gotoOk(page, "/train/bank");
      await page.getByTestId("lesson-card").click();
      await page.waitForURL(new RegExp(`/learn/lessons/${SLUG}\\?from=bank$`), { timeout: 120_000 });
      clock.clear();
    },
  );

  test("L3 (C-05, E60): a graded bank session's summary offers the legend lesson", async ({ page, persona, telemetry }) => {
    test.setTimeout(420_000);
    await persona("outbox");
    await refreshSessionClaims(page);
    await gotoOk(page, "/train/bank/session");
    const ref = await waitForSession(page);
    const payload = await sessionPayload(page.request, ref);
    forbidSolutions(telemetry, payload.items);
    expect(await solveAndGradeAll(page, itemsById(payload), 10)).toBe(payload.items.length);
    await openSummary(page);

    const res = await page.request.get(`/api/train/sessions/${ref}?include=summary`, { headers: { accept: "application/json" } });
    const summary = ((await res.json()) as { data: { themes: { key: string }[]; next: { lesson: { title: string } | null } } }).data;
    const title = summary.next.lesson?.title ?? "";
    // "forks in Morphy's Opera Game" when a lesson carries the session's top theme, else "Morphy's Opera Game".
    expect(title === GAME || /^[a-z ]+ in Morphy's Opera Game$/.test(title), `card title ${title}`).toBe(true);
    if (summary.themes[0]?.key === "fork") expect(title, "no lesson is tagged fork: the Opera Game, unmatched").toBe(GAME);

    const card = page.getByTestId("lesson-card");
    await expect(card).toHaveText(`Legend lesson: ${title} · 4 min`);
    await expect(card).toHaveAttribute("href", `/learn/lessons/${SLUG}?from=summary`);
    await card.click();
    await page.waitForURL(new RegExp(`/learn/lessons/${SLUG}\\?from=summary$`), { timeout: 120_000 });
    await telemetry.expect("train_summary_next_clicked", { target: "lesson" }, { count: 1, source: "client" });
  });

  test("L8: Compare with the legend → Another Position → the positions catalogue", async ({ member, page, seeded }) => {
    test.setTimeout(240_000);
    await member("A");
    await gotoOk(page, `/review/${seeded.LEGEND}/legend`);
    const another = page.getByTestId("compare-another");
    await expect(another).toBeVisible({ timeout: 120_000 });
    await expect(another).toHaveText("Another Position");
    await expect(another).toHaveAttribute("href", "/legends/positions");
    await another.click();
    await page.waitForURL(/\/legends\/positions$/, { timeout: 120_000 });
    await expect(page.getByTestId("positions-browser")).toBeVisible({ timeout: 60_000 });
  });

  test("S16 (C-07): the weakness rows link the lesson of their pattern @p6-merged", async ({ page, persona, reviewDb }) => {
    test.skip(!P6_MERGED, "Phase 6's weakness page is not in this base; the patch p6-lessons-for-weakness.patch lights it up");
    test.setTimeout(240_000);
    // P6's `weak-member` (real CC0 games graded by the e2e worker): with P6 merged, the weakness page lists pattern rows
    // only past its 20-game floor, which the plain `member` persona (one reviewed game) never reaches.
    await persona("weak-member");
    await refreshSessionClaims(page);
    const themes = (await reviewDb.$queryRaw<{ themes: string[] }[]>`SELECT themes FROM lessons WHERE "isPublished" = true`).flatMap((r) => r.themes);
    await gotoOk(page, "/train/weakness");
    const rows = page.locator("[data-pattern]");
    await expect(rows.first()).toBeVisible({ timeout: 120_000 });
    for (const row of await rows.all()) {
      const pattern = (await row.getAttribute("data-pattern")) ?? "";
      const link = row.getByRole("link", { name: /^Legend lesson:/ });
      if (themes.includes(pattern)) {
        await expect(link).toHaveAttribute("href", new RegExp(`/learn/lessons/[a-z0-9-]+\\?from=weakness$`));
      } else {
        await expect(link, `${pattern}: no published lesson, no link`).toHaveCount(0);
      }
    }
  });
});

onbTest.describe("learn lights up · onboarding", { tag: ["@p8", "@local-only"] }, () => {
  onbTest.use({ ...DEVICES["desktop-1440"] });

  onbTest("L9: Done → Play Your First Legend Position → Kasparov–Topalov from onboarding", async ({ page, leasePersona, upstream, request }) => {
    onbTest.setTimeout(420_000);
    const me = await leasePersona("onboarding-plan");
    await upstream.dodoFor(me.email, { webhook: false });
    await gotoStep(page, "plan");
    await expectStep(page, "plan");
    await clickReady(page, "onb-start-checkout");
    await expect(page).toHaveURL(/\/onboarding\/activating\?/, { timeout: 120_000 });
    const subscriptionId = new URL(page.url()).searchParams.get("subscription_id");
    expect(subscriptionId, "the return URL carries the subscription").toBeTruthy();
    const sub = await upstream.subscription(subscriptionId!);
    const res = await sendDodoWebhook(
      request,
      "subscription.active",
      trialSubscription({ clerkUserId: me.clerkUserId, customerId: sub.customer.customer_id, email: me.email, productId: String(sub.product_id), subscriptionId: subscriptionId! }),
    );
    expect(res.status, res.body).toBe(200);
    await expect(stage(page, "activating")).toHaveAttribute("data-state", "success", { timeout: 90_000 });
    await clickReady(page, "onb-activating-continue");
    await expectStep(page, "done");
    const cta = tid(page, "onb-first-position");
    await expect(cta).toHaveAttribute("href", "/play/legend/kasparov-topalov-1999?entry=onboarding");
    await expect(cta).toContainText("Play Your First Legend Position");
    await cta.click();
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 180_000, waitUntil: "commit" });
    await expect(page.getByTestId("legend-study-card")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("legend-game-header")).toContainText("Kasparov vs Topalov");
  });
});
