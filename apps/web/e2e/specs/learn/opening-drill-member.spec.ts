// S11 member states and S15 (phase-08 plan §4 S11 P8b, S15, §8.8, §12.3 `opening-drill` member parts; D8-10): the line
// drill → OPENING card → due → Train runner → grade loop, on rows the product writes.
//
// Data: the Italian Game drill as it is in Postgres (the seeded catalogue row + J8's drill line and move notes, served
// by `getDrill()`); the members are pool users leased into P8 personas by the real persona writer: `learn-fresh` (no
// opening card) and `learn-opening-due` (one Italian card, due an hour before the lease, written with TRN's own GOOD
// schedule). Every other row (the new card, the attempts, the session, its end) is written by LRN-3, W2, W1 and W4.
//
//   learn-fresh: a clean drill → LRN-3 creates the card (`created`, `rescheduled`) → "Line complete. In your review
//   queue · {dueLabel}." with the server time fixed by `serverNow.set()`; `opening_card_saved` reaches the PostHog sink.
//   Again with "Show the Move" (the blue arrow) → the card is not due → practice (`rescheduled: false`), same due.
//   learn-opening-due: /train "Opening lines · 1 due" → W2 {kind: "openings"} → the runner's OpeningLineItem → the
//   line → P5's grade bar suggests Good → Good → W1 → the summary ("Session summary · Opening lines") → the hub row
//   now reads "Next due …".
import { expect as pwExpect, mergeTests, type Page, type TestInfo } from "@playwright/test";
import { expectNoAxeViolations } from "../../devices/a11y";
import { refreshSessionClaims, signIn, test as authTest } from "../../fixtures/auth";
import { leasePersona } from "../../fixtures/lease";
import { expect, test as telemetryTest } from "../../fixtures/telemetry";
import { test as timeTest } from "../../fixtures/time";
import { poolEmail, poolSlot } from "../../fixtures/users";

const test = mergeTests(authTest, telemetryTest, timeTest);
test.describe.configure({ mode: "serial" });

const ITALIAN_USER_MOVES: [string, string][] = [
  ["e2", "e4"],
  ["g1", "f3"],
  ["f1", "c4"],
  ["c2", "c3"],
  ["d2", "d4"],
];
const DUE_LABEL = /^(Tomorrow|Mon|Tue|Wed|Thu|Fri|Sat|Sun) 08:00$|^[A-Z][a-z]{2} \d{1,2}$/;
const LRN3 = /\/api\/learn\/openings\/italian-game\/drill$/;

type DrillCard = { ref: string; due: string; dueLabel: string; created: boolean; rescheduled: boolean };

// The worker's second pool slot: the other P8 Learn specs lease the first one, so a concurrent run of one of them on
// the same worker index cannot reset this member between the drill's two saves.
const SLOT = 1;

async function lease(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, SLOT)), "");
  await leasePersona(name, testInfo, SLOT);
  await refreshSessionClaims(page);
}

const visible = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });

async function move(page: Page, from: string, to: string) {
  const board = page.getByTestId("drill-board");
  await board.locator(`[data-square="${from}"]`).click();
  await board.locator(`[data-square="${to}"]`).click();
}

/** Plays the Italian's five White moves (the replies come by themselves); `hintFirst` uses Show the Move first. */
async function playItalian(page: Page, opts: { hintFirst?: boolean } = {}) {
  for (let i = 0; i < ITALIAN_USER_MOVES.length; i++) {
    const [a, b] = ITALIAN_USER_MOVES[i]!;
    await pwExpect(page.getByTestId("drill-step")).toHaveText(`Move ${i * 2} of 10`, { timeout: 15_000 });
    if (i === 0 && opts.hintFirst) {
      await visible(page, "drill-hint").click();
      // The blue arrow (#0369a1) of the expected move.
      await pwExpect(page.getByTestId("drill-board").locator('[data-arrow="e2e4"]')).toBeAttached();
    }
    await move(page, a, b);
  }
  await pwExpect(page.getByTestId("drill-step")).toHaveText("Move 10 of 10", { timeout: 15_000 });
}

async function cardOf(res: import("@playwright/test").Response): Promise<DrillCard> {
  pwExpect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { data: { card: DrillCard } }).data.card;
}

test(
  "learn-fresh: a clean drill saves the line to the review queue; Again with a shown move is practice",
  { tag: ["@p8", "@local-only", "@state:V3LearnOpenings.complete_member", "@state:V3LearnOpenings.hint"] },
  async ({ page, serverNow, telemetry }, testInfo) => {
    test.setTimeout(180_000);
    await lease(page, testInfo, "learn-fresh");
    // A fixed server clock: LRN-3 grades at the request's `x-rc-now` (the device clock is clamped to it).
    const fixed = new Date();
    fixed.setUTCMinutes(0, 0, 0);
    await serverNow.set(fixed);

    await page.goto("/learn/openings/drill/italian-game");
    await pwExpect(page.getByTestId("line-drill")).toHaveAttribute("data-ready", "", { timeout: 60_000 });
    const first = page.waitForResponse((r) => LRN3.test(new URL(r.url()).pathname) && r.request().method() === "POST", { timeout: 30_000 });
    await playItalian(page);
    const card = await cardOf(await first);
    expect(card.created).toBe(true);
    expect(card.rescheduled).toBe(true);
    expect(card.ref).toMatch(/^o_/);
    expect(card.dueLabel).toMatch(DUE_LABEL);
    expect(new Date(card.due).getTime() - fixed.getTime(), "a GOOD first interval is at least the next release").toBeGreaterThan(8 * 3_600_000);
    const save = page.getByTestId("drill-save");
    await expect(save).toHaveAttribute("data-state", "complete_member");
    await expect(save).toHaveText(`Line complete. In your review queue · ${card.dueLabel}.`);
    await expect(visible(page, "drill-study")).toHaveAttribute("href", "/openings/italian-game");
    for (const id of ["drill-study", "drill-again"]) expect((await visible(page, id).boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
    await expectNoAxeViolations(page, { theme: "light" });
    await telemetry.expect("opening_drill_completed", { slug: "italian-game", mistakes_count: 0, hints_count: 0, visitor: "member" }, { count: 1 });
    await telemetry.expect("opening_card_saved", { slug: "italian-game", created: true, rescheduled: true, grade: "good" }, { source: "server", count: 1 });
    await telemetry.none("learn_paywall_hit");

    // Again: a practice repeat (the card is not due), with Show the Move on the first move.
    await visible(page, "drill-again").click();
    const second = page.waitForResponse((r) => LRN3.test(new URL(r.url()).pathname) && r.request().method() === "POST", { timeout: 30_000 });
    await playItalian(page, { hintFirst: true });
    const practice = await cardOf(await second);
    expect(practice.created).toBe(false);
    expect(practice.rescheduled).toBe(false);
    expect(practice.due).toBe(card.due);
    await expect(save).toHaveAttribute("data-state", "complete_member");
    await expect(save).toHaveText(`Line complete. In your review queue · ${card.dueLabel}.`);
    await telemetry.expect("opening_card_saved", { slug: "italian-game", created: false, rescheduled: false, grade: "hard" }, { source: "server", count: 1 });
    await serverNow.clear();
  },
);

test(
  "learn-opening-due: Train's Opening lines row → the runner's opening line → Good → the summary",
  { tag: ["@p8", "@state:V3TrainHub.openings_due"] },
  async ({ page, telemetry }, testInfo) => {
    test.setTimeout(180_000);
    await lease(page, testInfo, "learn-opening-due");
    await page.goto("/train");
    const row = visible(page, "train-all-openings");
    await expect(row).toContainText("Opening lines");
    await expect(row).toContainText("1 due");
    const created = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/train/sessions" && r.request().method() === "POST", { timeout: 30_000 });
    await row.click();
    const res = await created;
    expect([200, 201]).toContain(res.status());
    const payload = ((await res.json()) as { data: { ref: string; kind: string; items: { kind: string; sourceLabel: string }[] } }).data;
    expect(payload.kind).toBe("openings");
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]!.kind).toBe("opening_line");
    await page.waitForURL(new RegExp(`/train/bank/session\\?s=${payload.ref}`), { timeout: 60_000, waitUntil: "commit" });

    const lineItem = page.getByTestId("opening-line-item");
    await expect(lineItem).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("trainer-topbar-title")).toHaveText("Opening lines · 1 of 1");
    await expect(visible(page, "opening-line-source")).toHaveText("Opening line · Italian Game · C50");
    await pwExpect(page.getByTestId("drill-board")).toBeVisible({ timeout: 60_000 });
    await telemetry.expect("train_session_started", { kind: "openings", counts_toward_cap: false }, { count: 1 });
    await telemetry.expect("opening_drill_started", { slug: "italian-game", surface: "runner" }, { count: 1 });

    await playItalian(page);
    await expect(lineItem).toHaveAttribute("data-state", "complete");
    const grades = visible(page, "trainer-grades");
    await expect(grades).toBeVisible();
    const good = grades.locator('[data-grade="good"]');
    await expect(good).toHaveAttribute("data-suggested", "");
    expect((await good.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expectNoAxeViolations(page, { theme: "light" });
    const flushed = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/train/attempts" && r.request().method() === "POST", { timeout: 30_000 });
    await good.click();
    await telemetry.expect("train_item_graded", { grade: "good", suggested: "good", kind: "opening_line", first_try: true }, { count: 1 });
    await expect(page.getByTestId("trainer-done")).toBeVisible();
    await page.getByTestId("trainer-see-summary").click();
    const w1 = await flushed;
    expect(w1.status()).toBe(200);
    const result = ((await w1.json()) as { data: { results: { status: string; card?: { ref: string; scheduled: boolean } }[] } }).data.results;
    expect(result[0]?.status).toBe("ok");
    expect(result[0]?.card?.scheduled).toBe(true);

    await page.waitForURL(new RegExp(`/train/session/${payload.ref}/summary`), { timeout: 30_000 });
    await expect(page.getByTestId("summary-eyebrow")).toHaveText("Session summary · Opening lines");

    // Back on the hub, nothing is due any more: the row reads "Next due …".
    await page.goto("/train");
    await expect(visible(page, "train-all-openings")).toContainText(/Next due /);
  },
);
