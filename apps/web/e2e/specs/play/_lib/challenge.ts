// Shared steps of the challenge specs (phase-09 plan §12.4). Requests run inside the signed-in page (same origin, the
// browser's own cookies and Origin header), exactly as the app's client sends them.
import { mergeTests, test as baseTest, type Page } from "@playwright/test";
import { test as authTest } from "../../../fixtures/auth";
import { ChessBoardHelper } from "../../../fixtures/chess-board";
import { expect, test as telemetryTest } from "../../../fixtures/telemetry";

export const test = mergeTests(authTest, telemetryTest);
export { expect };

export type CreateBody = {
  startFrom: "start" | "legend" | "shared";
  positionSlug?: string;
  sharedCode?: string;
  tc: string;
  color: "white" | "black" | "random";
  rated?: boolean;
};

export type ApiAnswer<T = unknown> = { status: number; body: T };

/**
 * A same-origin request with the page's cookies (`page.request` shares the browser context's cookie jar) and the
 * app's own Origin, as the browser's fetch sends it (the middleware refuses a cross-site mutation). Independent of the
 * page's current navigation, so a client redirect in flight cannot abort it.
 */
export async function pageFetch<T = unknown>(page: Page, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<ApiAnswer<T>> {
  const base = process.env.E2E_BASE_URL?.replace(/\/$/, "") || new URL(page.url()).origin;
  const res = await page.request.fetch(path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", origin: base, "sec-fetch-site": "same-origin", ...(init.headers ?? {}) },
    data: init.body === undefined ? undefined : JSON.stringify(init.body),
    failOnStatusCode: false,
  });
  const text = await res.text();
  return { status: res.status(), body: (text ? JSON.parse(text) : null) as T };
}

/**
 * goto that retries once when a client-side redirect of the previous page aborts it (a shared `next dev`). The retry
 * is never silent: it is annotated on the test (`nav-retry`, in the report and results.json) and logged, so a
 * regression of the race it hides (a navigation superseded under the page: INTEGRATE-FULL §5.1) stays visible
 * (verify-1 tests F5).
 */
export async function gotoOk(page: Page, url: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto(url, { waitUntil: "load" });
      return;
    } catch (error) {
      if (attempt > 0 || !/ERR_ABORTED|frame was detached|interrupted/i.test(String(error))) throw error;
      const description = `${url}: ${String(error).split("\n")[0]}`;
      baseTest.info().annotations.push({ type: "nav-retry", description });
      console.warn(`[gotoOk] navigation retried once: ${description}`);
    }
  }
}

/** Clicks a control once React has hydrated it (a click on server-rendered markup before hydration is lost). */
export async function clickReady(page: Page, testId: string, timeout = 90_000): Promise<void> {
  await page.waitForFunction(
    (id) =>
      [...document.querySelectorAll(`[data-testid="${id}"]`)].some(
        (el) => (el as HTMLElement).offsetParent !== null && Object.keys(el).some((k) => k.startsWith("__reactProps")),
      ),
    testId,
    { timeout },
  );
  await page.locator(`[data-testid="${testId}"]:visible`).first().click();
}

/** CHL-1 through the real endpoint (fresh Idempotency-Key); returns the code and the absolute /join URL. */
export async function createChallenge(page: Page, body: CreateBody): Promise<{ code: string; url: string }> {
  const res = await pageFetch<{ data: { code: string; url: string } }>(page, "/api/challenges", {
    method: "POST",
    body,
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { code: res.body.data.code, url: res.body.data.url };
}

/** Both players see the board started; one move each; `resigner` resigns (leaves no live game behind). */
export async function playOutAndResign(a: Page, b: Page, resigner: "a" | "b" = "a"): Promise<void> {
  const [ba, bb] = [new ChessBoardHelper(a), new ChessBoardHelper(b)];
  await Promise.all([ba.waitForBoard().then(() => ba.waitForGameStarted(90_000)), bb.waitForBoard().then(() => bb.waitForGameStarted(90_000))]);
  const [ca, cb] = await Promise.all([ba.detectPlayerColor(), bb.detectPlayerColor()]);
  expect(ca).not.toBe(cb);
  const byColor = { [ca]: ba, [cb]: bb } as Record<"w" | "b", ChessBoardHelper>;
  const first = await ba.getCurrentTurn();
  const second = first === "w" ? "b" : "w";
  await byColor[first].waitForTurn(first, 60_000);
  await byColor[first].playValidMove(first);
  await byColor[second].waitForTurn(second);
  await byColor[second].playValidMove(second);
  const quitter = resigner === "a" ? ba : bb;
  await quitter.resign();
  await expect(quitter.gameResult()).toBeVisible({ timeout: 15_000 });
}

/**
 * Ends a fresh game by Abort at the first move: both see "Game aborted". An aborted game changes no rating and is not
 * counted by the pair cap (§8.5 rule 5), so a spec on shared letter users stays repeatable on a persistent database
 * (verify-2 plan M-2: playing it out moved H's and I's ratings and turned the 4th run in 24 h casual).
 */
export async function abortAtFirstMove(a: Page, b: Page): Promise<void> {
  await Promise.all([new ChessBoardHelper(a).waitForBoard(), new ChessBoardHelper(b).waitForBoard()]);
  const abort = a.locator('[data-testid="abort-button"]:visible, [data-testid="abort-button-bar"]:visible').first();
  await expect(abort).toBeVisible({ timeout: 90_000 });
  await abort.click();
  for (const p of [a, b]) {
    await expect(p.locator('[data-testid="game-result-title"]:visible').first()).toHaveText("Game aborted", { timeout: 30_000 });
  }
}

/** The signed-in viewer's user ref (GET /api/me): the `distinct_id` of their server events. */
export async function viewerRef(page: Page): Promise<string> {
  const res = await pageFetch<{ data?: { user?: { ref?: string } } }>(page, "/api/me");
  const ref = res.body.data?.user?.ref;
  expect(ref, `GET /api/me gave no user ref (${res.status})`).toBeTruthy();
  return ref!;
}
