// Lesson e2e helpers (phase-08 plan §12.3 `lesson*.spec.ts`): the P1 auth + telemetry fixtures (the console guard,
// the client/server event recorder and its PII guard), the persona lease on the worker's pool user, and the player on
// screen (`data-phase`, `data-ply`, the board) driven with Playwright's clock (`page.clock`): autoplay is one ply every
// 2 s, so `tick()` advances the fake clock by one step and waits for the render.
//
// The lesson is the Opera Game (J7 build of content/lessons/morphy-opera-game.json, published on the local database
// with `--reviewed-by=stage-a-local`): plies 19–33, checkpoints 25 (13.Rxd7, best), 31 (16.Qb8+, brilliant),
// 33 (17.Rd8#, best). The design copy below is that file's.
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect as pwExpect, mergeTests, type Browser, type Locator, type Page, type TestInfo } from "@playwright/test";
import { refreshSessionClaims, signIn, test as authTest } from "../../../fixtures/auth";
import { ChessBoardHelper } from "../../../fixtures/chess-board";
import { leasePersona } from "../../../fixtures/lease";
import { test as telemetryTest } from "../../../fixtures/telemetry";
import { poolEmail, poolSlot } from "../../../fixtures/users";

const merged = mergeTests(authTest, telemetryTest);

/**
 * A run against a second local `next dev` (E2E_BASE_URL on another port than the stack's web, stage A's private
 * servers): the shared socket server only allows the stack web's origin, so the app shell's realtime connect from
 * /home logs CORS errors that are the harness's, not the product's. Nothing else is allowed.
 */
const PRIVATE_ORIGIN = /^http:\/\/localhost:(?!3805)\d+$/.test(process.env.E2E_BASE_URL ?? "");
export const test = PRIVATE_ORIGIN
  ? merged.extend({
      // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from a destructuring pattern
      allowConsole: async ({}, provide) => provide([/socket\.io\/\?EIO=4/, /WebSocket connection to 'ws:\/\/localhost:\d+\/socket\.io/]),
    })
  : merged;
export { expect } from "@playwright/test";

export const SLUG = "morphy-opera-game";
export const LESSON = `/learn/lessons/${SLUG}`;
export const START_PLY = 18;
// The first checkpoint's prompt and hint, read from the lesson source the J7 build publishes (fix-r8: a hard-coded copy
// went stale when e15c0f89 rewrote the hint; the specs check that the player shows the published text, not a wording).
export const OPERA_SOURCE = JSON.parse(readFileSync(path.join(process.cwd(), "content/lessons/morphy-opera-game.json"), "utf8")) as {
  intro: string;
  outro: string;
  narration: Record<string, string>;
  checkpoints: { ply: number; prompt: string; hint: string; correctText: string }[];
};
const CHECKPOINT_25 = OPERA_SOURCE.checkpoints.find((c) => c.ply === 25)!;
export const PROMPT_25 = CHECKPOINT_25.prompt;
export const HINT_25 = CHECKPOINT_25.hint;
export const CORRECT_25 = CHECKPOINT_25.correctText;
/** The intro's first sentence (what the player opens on). */
export const INTRO_FIRST = `${OPERA_SOURCE.intro.split(". ")[0]!}.`;
/** Autoplay step at 1× (TRN `AUTOPLAY_BASE_MS`). */
export const STEP_MS = 2_000;

/** Signs `page` in as this worker's pool user and resets it to persona `name` (P8 personas, e2e/personas/p08.ts). */
export async function lease(page: Page, testInfo: TestInfo, name: string): Promise<string> {
  const email = poolEmail(poolSlot(testInfo.parallelIndex, 0));
  await signIn(page, email, "");
  await leasePersona(name, testInfo);
  await refreshSessionClaims(page);
  return email;
}

/** The signed-in member's ref (the server events' distinct_id). */
export async function viewerRef(page: Page): Promise<string> {
  const res = await page.request.get("/api/me", { headers: { accept: "application/json" } });
  const ref = ((await res.json()) as { data?: { user?: { ref?: string } } }).data?.user?.ref;
  if (!ref) throw new Error("GET /api/me has no user ref");
  return ref;
}

/**
 * Playwright's clock, paused: autoplay moves only when a spec advances it (`tick()`). clerk-js reads the same fake
 * clock, so it would never refresh the session token while time stands still; `LessonPage.fresh()` mints a fresh token
 * (`refreshSessionClaims`, a real FAPI call) before every step that writes, as clerk-js does every ~50 s in real use.
 */
export async function installPausedClock(page: Page): Promise<void> {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
}

export class LessonPage {
  readonly page: Page;
  readonly player: Locator;
  readonly board: ChessBoardHelper;
  constructor(page: Page) {
    this.page = page;
    this.player = page.getByTestId("lesson-player");
    this.board = new ChessBoardHelper(page);
  }

  async open(query = "?from=legend"): Promise<void> {
    // `next dev` may abort a first navigation while it compiles or hot-reloads (the signIn fixture retries the same way).
    await this.page.goto(`${LESSON}${query}`).catch(async (err: unknown) => {
      if (!String(err).includes("ERR_ABORTED")) throw err;
      await this.page.goto(`${LESSON}${query}`);
    });
    await this.player.waitFor({ state: "visible", timeout: 90_000 });
  }

  phase(): Promise<string | null> {
    return this.player.getAttribute("data-phase");
  }

  async ply(): Promise<number> {
    return Number(await this.player.getAttribute("data-ply"));
  }

  /** A fresh session token (see installPausedClock): the next LRN-2 flush is authenticated. */
  async fresh(): Promise<void> {
    await refreshSessionClaims(this.page);
  }

  /** Advances the fake clock by one autoplay step and waits until the player moved on. */
  async tick(): Promise<void> {
    const before = `${await this.ply()}|${await this.phase()}`;
    await this.fresh();
    await this.page.clock.runFor(STEP_MS);
    await this.page.waitForFunction(
      (prev) => {
        const el = document.querySelector('[data-testid="lesson-player"]');
        return !!el && `${el.getAttribute("data-ply")}|${el.getAttribute("data-phase")}` !== prev;
      },
      before,
      { timeout: 10_000 },
    );
  }

  /** Autoplays until the player waits for a guess (or reaches `ply`). */
  async playUntilGuess(maxSteps = 12): Promise<void> {
    for (let i = 0; i < maxSteps; i++) {
      if ((await this.phase()) === "guess") return;
      await this.tick();
    }
    throw new Error(`no guess after ${maxSteps} steps (ply ${await this.ply()}, phase ${await this.phase()})`);
  }

  async playUntilPly(target: number): Promise<void> {
    for (let i = 0; i < 20 && (await this.ply()) < target; i++) await this.tick();
  }

  /** The side panel's Play Lesson / Pause button (its label is asserted; a phone hides the panel and keeps the node). */
  primary(): Locator {
    return this.page.getByTestId("lesson-primary");
  }

  /**
   * Presses Play Lesson / Pause where this layout shows it: the side panel's button, or on a phone the transport's
   * play button in the footer (the panel is not on screen there, so a click on `lesson-primary` waited for the whole
   * test timeout on webkit-iphone: CI run 53001453692).
   */
  async pressPrimary(): Promise<void> {
    await this.page.locator('[data-testid="lesson-primary"]:visible, [data-testid="lesson-transport-phone"] button[aria-pressed]:visible').first().click();
  }

  text(): Locator {
    return this.page.getByTestId("lesson-text");
  }

  async move(from: string, to: string): Promise<void> {
    await this.fresh();
    await this.board.makeMove(from, to);
  }

  /** "Finish Lesson" → S8 (`/complete?run=`). */
  async finish(): Promise<void> {
    await this.fresh();
    // The side panel's Finish Lesson, or the phone footer's (`lesson-finish-phone`).
    await this.page.locator('[data-testid="lesson-finish"]:visible, [data-testid="lesson-finish-phone"]:visible').first().click();
    // The client navigation runs on timers too (the router, the 3 s flush budget): let the paused clock move.
    const done = /\/learn\/lessons\/morphy-opera-game\/complete\?run=/;
    for (let i = 0; i < 60 && !done.test(this.page.url()); i++) {
      await this.page.clock.runFor(250);
      await this.page.waitForTimeout(250);
    }
    await this.page.waitForURL(done, { timeout: 30_000 });
    await this.page.getByTestId("lesson-complete").waitFor({ timeout: 60_000 });
  }

  /** Every LRN-2 response of this page from now on (status codes, in order). */
  recordProgressPosts(): number[] {
    const statuses: number[] = [];
    this.page.on("response", (res) => {
      if (res.request().method() === "POST" && res.url().includes(`/api/learn/lessons/${SLUG}/progress`)) statuses.push(res.status());
    });
    return statuses;
  }
}

/**
 * The legend page's member island ("Lessons with Morphy · 1 of 1", WP-3's `LessonProgressIsland`, LRN-1) for the
 * signed-in member of `page`, read in a second context without the paused clock (the island refreshes the Clerk
 * session before its fetch, and clerk-js's own timers stand still under `installPausedClock`).
 */
export async function legendIslandPill(page: Page, browser: Browser, legendSlug = "paul-morphy"): Promise<string> {
  await refreshSessionClaims(page);
  const context = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const p = await context.newPage();
    await p.goto(`/legends/${legendSlug}`);
    await pwExpect(p.getByTestId("lesson-progress-island")).toContainText("Lessons with Morphy");
    const pill = p.getByTestId("lesson-progress-pill");
    await pill.waitFor({ timeout: 30_000 });
    return (await pill.textContent()) ?? "";
  } finally {
    await context.close();
  }
}
