// S11 · The line drill (P8 plan S11, §8.8, §12.3 `opening-drill`, the signed-out part and the P8a member state). Data:
// the Italian Game drill as it is in Postgres (the seeded catalogue row + WP-0's drill line and move notes through J8's
// enrich step), served by `getDrill()`; the Philidor Defense (a Black-side line) from the seeded ECO catalogue. Users:
// signed out, E2E member A (`complete_local`), E2E non-member R (`complete_none`); the lapsed variant uses the
// visitor hint cookies on the static page (Clerk blocked), as the Learn kit spec does: no lapsed test user exists.
//
//   out: a wrong move slides back with the status text; Show the Move draws the arrow; complete → the trial CTA, and
//   no `/api/learn` (or any API) request; telemetry; Again. A Black-side line opens with White's move. The drill pages
//   load chess.js (the positive control of opening-stepper.spec's network assertion).
//   The member save (P8b `complete_member` with `LRN-3`) is WP-8's `opening-drill-member.spec.ts`; the member test here
//   checks that a member's completion now saves (P8a's `complete_local` is what a member sees with `learn-v3` off).
import { expect as pwExpect, mergeTests, test as base, type Page } from "@playwright/test";
import { expectNoAxeViolations } from "../../devices/a11y";
import { test as authTest } from "../../fixtures/auth";
import { expect, test as telemetryTest } from "../../fixtures/telemetry";
import { SIGN_UP_PATH } from "../../fixtures/p11-build";

const test = mergeTests(telemetryTest, authTest);

const CHESS_JS_MARKER = "must contain six space-delimited fields";
const ITALIAN_USER_MOVES: [string, string][] = [
  ["e2", "e4"],
  ["g1", "f3"],
  ["f1", "c4"],
  ["c2", "c3"],
  ["d2", "d4"],
];

const visible = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true });
const drill = (page: Page) => page.getByTestId("line-drill");
const stepLabel = (page: Page) => page.getByTestId("drill-step");

async function openDrill(page: Page, path: string) {
  const res = await page.goto(path);
  pwExpect(res?.status(), path).toBe(200);
  await pwExpect(drill(page)).toHaveAttribute("data-ready", "", { timeout: 60_000 });
}

async function move(page: Page, from: string, to: string) {
  const board = page.getByTestId("drill-board");
  await board.locator(`[data-square="${from}"]`).click();
  await board.locator(`[data-square="${to}"]`).click();
}

/** Plays the Italian's five White moves cleanly (the replies come by themselves). */
async function playItalian(page: Page, from = 0) {
  for (let i = from; i < ITALIAN_USER_MOVES.length; i++) {
    const [a, b] = ITALIAN_USER_MOVES[i]!;
    // The user's turn comes after the reply: 2 plies per round.
    await pwExpect(stepLabel(page)).toHaveText(`Move ${i * 2} of 10`, { timeout: 10_000 });
    await move(page, a, b);
  }
  await pwExpect(drill(page)).toHaveAttribute("data-state", /^complete_/, { timeout: 10_000 });
  await pwExpect(stepLabel(page)).toHaveText("Move 10 of 10");
}

test.describe("Opening drill, signed out @p8 @public", () => {
  test("the guide's Italian drill: wrong move, Show the Move, completion with the trial CTA and no request @state:V3LearnOpenings.drilling @state:V3LearnOpenings.wrong @state:V3LearnOpenings.complete_out", async ({
    page,
    telemetry,
  }) => {
    const scripts: Promise<string>[] = [];
    page.on("response", (r) => {
      if (r.request().resourceType() === "script" && r.ok()) scripts.push(r.text().catch(() => ""));
    });
    await openDrill(page, "/learn/openings");
    await expect(page.locator("h1")).toHaveText("Drill the Italian");
    await expect(page.getByTestId("drill-top")).toHaveText("Black · replies automatically");
    await expect(page.getByTestId("drill-progress-label")).toHaveText("0 of 5 White moves");
    await telemetry.expect("opening_drill_started", { slug: "italian-game", visitor: "out", surface: "guide" }, { count: 1 });
    await telemetry.expect("guide_viewed", { guide: "openings" });

    const apiCalls: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/api/")) apiCalls.push(r.url());
    });

    // 1.e4, then Black's 1…e5 by itself.
    await move(page, "e2", "e4");
    await expect(stepLabel(page)).toHaveText("Move 2 of 10", { timeout: 5_000 });
    await expect(page.getByTestId("drill-idea")).toHaveText("1…e5 claims the same space.");

    // A wrong move: shown with the status, then slides back.
    await move(page, "b1", "c3");
    await expect(drill(page)).toHaveAttribute("data-state", "wrong");
    await expect(page.getByTestId("drill-status")).toHaveText("Nc3 is a fine move, but it isn't the Italian. 2.Nf3 develops with tempo: it attacks e5.");
    await expect(drill(page)).toHaveAttribute("data-state", "drilling", { timeout: 3_000 });
    await expect(page.getByTestId("drill-board").locator('[data-square="b1"] img')).toHaveCount(1);
    await expect(stepLabel(page)).toHaveText("Move 2 of 10");

    // Show the Move: the blue arrow g1→f3.
    await visible(page, "drill-hint").click();
    await expect(drill(page)).toHaveAttribute("data-state", "hint");
    await expect(page.getByTestId("drill-board").locator('[data-arrow="g1f3"]')).toBeAttached();

    await playItalian(page, 1);
    await expect(drill(page)).toHaveAttribute("data-state", "complete_out");
    await expect(page.getByTestId("drill-complete")).toContainText("Line complete. Start your free trial to get this line back tomorrow.");
    const cta = visible(page, "drill-cta");
    await expect(cta).toHaveText(/Start 7-day Free Trial/);
    await expect(cta).toHaveAttribute("href", `${SIGN_UP_PATH}?redirect_url=${encodeURIComponent("/learn/openings/drill/italian-game")}`);
    await telemetry.expect("learn_paywall_hit", { surface: "drill_save", visitor: "out" }, { count: 1 });
    await telemetry.expect("opening_drill_completed", { slug: "italian-game", mistakes_count: 1, hints_count: 1, visitor: "out" }, { count: 1 });
    expect(apiCalls, "a signed-out drill and its completion send no request").toEqual([]);

    // Again: a new run from the start.
    await visible(page, "drill-again").click();
    await expect(stepLabel(page)).toHaveText("Move 0 of 10");
    await expect(drill(page)).toHaveAttribute("data-state", "drilling");
    await telemetry.expect("opening_drill_started", { surface: "guide" }, { count: 2 });

    await page.waitForLoadState("networkidle");
    const bodies = await Promise.all(scripts);
    expect(bodies.some((b) => b.includes(CHESS_JS_MARKER)), "the drill loads chess.js (lazily)").toBe(true);
  });

  test("the guide's parts and table of contents", async ({ page }) => {
    await openDrill(page, "/learn/openings");
    for (const id of ["why", "principles", "leave-theory"]) await expect(page.getByTestId(`guide-part-${id}`)).toBeAttached();
    await page.getByTestId("guide-toc-principles").filter({ visible: true }).click();
    await expect(page.getByTestId("guide-part-principles")).toBeInViewport();
    await expect(page).toHaveURL(/#principles$/);
  });

  test("a Black-side line opens with White's move by itself (Philidor Defense) @state:V3LearnOpenings.drilling", async ({ page }) => {
    await openDrill(page, "/learn/openings/drill/philidor-defense");
    await expect(page.locator("h1")).toHaveText("Drill the Philidor");
    await expect(page.getByTestId("drill-top")).toHaveText("White · replies automatically");
    await expect(page.getByText("You · Black")).toBeVisible();
    await expect(stepLabel(page)).toHaveText("Move 1 of 4", { timeout: 5_000 });
    await move(page, "e7", "e5");
    await expect(stepLabel(page)).toHaveText("Move 3 of 4", { timeout: 5_000 });
    await move(page, "d7", "d6");
    await expect(drill(page)).toHaveAttribute("data-state", "complete_out");
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe-clean, one viewport, 44 px controls (${theme})`, async ({ page }) => {
      await openDrill(page, "/learn/openings");
      await expectNoAxeViolations(page, { theme });
      const fits = await page.evaluate(() => document.scrollingElement!.scrollHeight <= window.innerHeight);
      expect(fits, "the page itself never scrolls").toBe(true);
      for (const id of ["drill-hint", "drill-restart"]) expect((await visible(page, id).boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
    });
  }

  test("a line shorter than 4 plies has no drill page", async ({ page }) => {
    const res = await page.goto("/learn/openings/drill/caro-kann-defense");
    expect(res?.status()).toBe(404);
  });
});

test.describe("Opening drill, signed in (P8a) @p8", () => {
  test("a member completes: the line goes to the review queue (P8b LRN-3), Study the Ideas, Again, no paywall", async ({
    authedPage: page,
    telemetry,
  }) => {
    await openDrill(page, "/learn/openings/drill/italian-game");
    await expect(page.locator("h1")).toHaveText("Drill the Italian");
    const learnCalls: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/api/learn")) learnCalls.push(r.url());
    });
    await playItalian(page);
    await expect(drill(page)).toHaveAttribute("data-state", "complete_local");
    // P8b (WP-8): the member save lights the completion (opening-drill-member.spec.ts covers its states).
    await expect(page.getByTestId("drill-save")).toHaveAttribute("data-state", "complete_member", { timeout: 15_000 });
    await expect(page.getByTestId("drill-complete")).toContainText("Line complete. In your review queue · ");
    await expect(visible(page, "drill-study")).toHaveAttribute("href", "/openings/italian-game");
    await expect(visible(page, "drill-again")).toBeVisible();
    await telemetry.expect("opening_drill_completed", { slug: "italian-game", mistakes_count: 0, hints_count: 0, visitor: "member" }, { count: 1 });
    await telemetry.none("learn_paywall_hit");
    expect(learnCalls.map((u) => new URL(u).pathname), "P8b: one LRN-3 save").toEqual(["/api/learn/openings/italian-game/drill"]);
  });

  test("a signed-in non-member gets the trial CTA to pricing @state:V3LearnOpenings.complete_none", async ({ nonMemberPage: page, telemetry }) => {
    await openDrill(page, "/learn/openings/drill/italian-game");
    await playItalian(page);
    await expect(drill(page)).toHaveAttribute("data-state", "complete_none");
    await expect(visible(page, "drill-cta")).toHaveAttribute(
      "href",
      `/pricing?reason=required&redirect_url=${encodeURIComponent("/learn/openings/drill/italian-game")}`,
    );
    await telemetry.expect("learn_paywall_hit", { surface: "drill_save", visitor: "none" }, { count: 1 });
  });
});

// The lapsed hint (`md.lapsed`) without a lapsed test user: the cookies clerk-js would hold, set in the page, with every
// Clerk request aborted so nothing refreshes or clears them (the static Learn pages skip Clerk's middleware).
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const jwt = (payload: object) => `${b64url('{"alg":"RS256","typ":"JWT"}')}.${b64url(JSON.stringify(payload))}.c2ln`;

base.describe("Opening drill, lapsed visitor @p8 @public", () => {
  base("a lapsed visitor gets the renew copy and CTA @state:V3LearnOpenings.complete_lapsed", async ({ page }) => {
    await page.route(/clerk\.(accounts\.dev|com|dev)|\/npm\/@clerk\/|clerk\.browser|clerk\.headless/, (route) => route.abort());
    await openDrill(page, "/learn/openings/drill/italian-game");
    const now = Math.floor(Date.now() / 1000);
    const md = { v: 1, onboarded: true, entitled: false, lapsed: true, trialUsed: true, role: "USER" };
    await page.evaluate(
      ({ uat, token }) => {
        document.cookie = `__client_uat=${uat}; path=/`;
        document.cookie = `__session=${token}; path=/`;
        window.dispatchEvent(new Event("focus"));
      },
      { uat: String(now), token: jwt({ md, iat: now, exp: now + 3600 }) },
    );
    await playItalian(page);
    await pwExpect(drill(page)).toHaveAttribute("data-state", "complete_lapsed");
    await pwExpect(page.getByTestId("drill-complete")).toContainText("Line complete. Renew your membership to get this line back tomorrow.");
    const cta = visible(page, "drill-cta");
    await pwExpect(cta).toHaveText(/Renew · \$\d+(?:\.\d{2})?\/month/);
    await pwExpect(cta).toHaveAttribute("href", `/pricing?reason=ended&redirect_url=${encodeURIComponent("/learn/openings/drill/italian-game")}`);
  });
});
