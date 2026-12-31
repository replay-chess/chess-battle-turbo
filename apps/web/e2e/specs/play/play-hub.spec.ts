// The Play hub, end to end (phase-09 plan §1.3 step 1, §4.1, §12.4 `play-hub.spec.ts`): member A opens /play (no
// client fetch on mount), switches tabs by click and with 1–4, searches the legend list ("Kasparov" filters, "zzz" is
// `search_empty`, Clear Search), moves the Bot slider to 1600 and finds it after a reload (synced prefs), sees a
// sibling tab follow without a GET, gets the `limit` banner for a 402 and the `error` banner (selections kept) for a
// 500, then the Bot CTA creates a real bot game. Data: the run's database — the practice positions `seed:content`
// wrote, A's `user_settings` row written by the real ME-3 route, the game written by the real PLAY-1 route.
import type { Page, Request } from "@playwright/test";
import { expect, gotoOk, pageFetch, test } from "./_lib/challenge";

type PrefsBody = { data: { prefs: { play: Record<string, unknown> }; version: number } };

/** A's remembered hub choices back to "nothing saved" (null resets a leaf), through the real route. */
async function resetPrefs(page: Page): Promise<void> {
  const cur = await pageFetch<PrefsBody>(page, "/api/me/preferences");
  expect(cur.status).toBe(200);
  const play = Object.fromEntries(Object.keys(cur.body.data.prefs.play).map((k) => [k, null]));
  if (Object.keys(play).length === 0) return;
  const res = await pageFetch(page, "/api/me/preferences", { method: "PATCH", body: { patch: { play }, baseVersion: cur.body.data.version } });
  expect(res.status).toBe(200);
}

async function openHub(page: Page, path = "/play"): Promise<void> {
  await gotoOk(page, path);
  // While /play streams, loading.tsx's skeleton (`play-hub-skeleton`) and the streamed hub can both be
  // in the document until React swaps them (qa-chromium run, 2026-11-19: a strict-mode violation here). Wait for the
  // hydrated hub, then for the skeleton to be gone.
  await expect(page.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
  await expect(page.getByTestId("play-hub-skeleton")).toHaveCount(0, { timeout: 30_000 });
}

const isHubFetch = (r: Request) => /\/api\/(me\/preferences|positions|challenges|games|matchmaking|play)/.test(new URL(r.url()).pathname);

test.describe("play hub @smoke @p9", () => {
  test(
    "tabs, keys, legend search, synced strength, limit and error banners, then a real bot game",
    {
      tag: [
        "@state:V3PlayHub.default",
        "@state:V3PlayHub.search_empty",
        "@state:V3PlayHub.limit",
        "@state:V3PlayHub.error",
        "@state:V3PlayHub.creating",
        "@state:V3PlayHub.legend",
        "@state:V3PlayHub.bot",
        "@state:V3PlayHub.friend",
        "@state:V3PlayHub.online",
      ],
    },
    async ({ authedPage: page, telemetry, hasTouch, browserName }) => {
      test.setTimeout(300_000);
      await resetPrefs(page);

      // First paint from the server: no hub request from the page on mount.
      const early: string[] = [];
      const onRequest = (r: Request) => {
        if (isHubFetch(r)) early.push(`${r.method()} ${new URL(r.url()).pathname}`);
      };
      page.on("request", onRequest);
      await openHub(page);
      await page.waitForTimeout(1_500);
      page.off("request", onRequest);
      expect(early).toEqual([]);

      const hub = page.getByTestId("play-hub");
      await expect(hub).toHaveAttribute("data-tab", "online");
      await expect(page.getByRole("heading", { level: 1, name: "New Game" })).toBeVisible();
      await expect(page.getByTestId("hub-cta")).toHaveText(/Find Opponent/);
      await telemetry.expect("play_hub_viewed", { tab: "online", source: "nav" }, { source: "client", count: 1 });
      // The hub RSC's after(): the denominator of the §9.1 invocation budget (a hashed ref; parallel tests render hubs
      // too, so this asserts the event and its shape, not a count).
      await telemetry.expect("play_hub_rendered", { tab: "online", has_live_game: false }, { source: "server" });

      // Tabs by click, then by keys 1–4 (focus on the page body, not a field).
      await page.getByTestId("hub-tab-bot").click();
      await expect(hub).toHaveAttribute("data-tab", "bot");
      await expect(page).toHaveURL(/[?&]tab=bot/);
      await page.getByTestId("hub-tab-friend").click();
      await expect(hub).toHaveAttribute("data-tab", "friend");
      await page.locator("body").click({ position: { x: 2, y: 2 } }).catch(() => undefined);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      if (hasTouch) {
        // A coarse pointer (phones, the webkit-iphone project) has no single-key shortcuts by design (useHubKeys
        // `coarse`; plan §4.1 "Keyboard (desktop)"): a key changes nothing, the tabs are tapped.
        await page.keyboard.press("1");
        await expect(hub).toHaveAttribute("data-tab", "friend");
        await page.getByTestId("hub-tab-online").click();
        await expect(hub).toHaveAttribute("data-tab", "online");
      } else {
        await page.keyboard.press("1");
        await expect(hub).toHaveAttribute("data-tab", "legend");
        await page.keyboard.press("2");
        await expect(hub).toHaveAttribute("data-tab", "bot");
        await page.keyboard.press("3");
        await expect(hub).toHaveAttribute("data-tab", "friend");
        await page.keyboard.press("4");
        await expect(hub).toHaveAttribute("data-tab", "online");
        await telemetry.expect("play_tab_changed", { from: "friend", to: "online", input: "key" }, { source: "client" });
      }

      // The URL carries the chosen tab and clock. fix-r25: Online is always a random colour, so the tab shows no
      // colour picker (Legend, Bot and Friend keep theirs) and the URL carries no colour.
      await page.getByTestId("hub-tc-3+2").click();
      await expect(page).toHaveURL(/tab=online.*tc=3%2B2/);
      await expect(page.getByTestId("hub-colour")).toHaveCount(0);
      expect(new URL(page.url()).searchParams.has("color")).toBe(false);
      await expect(page.getByTestId("hub-cta-note")).toHaveText("Rated · Blitz pool · you play a random colour");

      // Legend: "/" focuses the search; "Kasparov" filters; "zzz" is search_empty; Clear Search.
      if (hasTouch) await page.getByTestId("hub-tab-legend").click();
      else await page.keyboard.press("1");
      await expect(hub).toHaveAttribute("data-tab", "legend");
      const all = await page.getByTestId("hub-legend-option").count();
      expect(all).toBeGreaterThanOrEqual(3);
      if (hasTouch) await page.getByTestId("hub-legend-search").click();
      else await page.keyboard.press("/");
      await expect(page.getByTestId("hub-legend-search")).toBeFocused();
      await page.keyboard.type("Kasparov");
      telemetry.forbid("Kasparov");
      await expect(page.getByTestId("hub-legend-option")).toHaveCount(1);
      await expect(page.getByTestId("hub-legend-option")).toContainText("Kasparov vs Topalov");
      await page.getByTestId("hub-legend-search").fill("zzz");
      telemetry.forbid("zzz");
      await expect(hub).toHaveAttribute("data-state", "search_empty");
      await expect(page.getByTestId("hub-legend-empty")).toContainText("No legends match “zzz”");
      await expect(page.getByTestId("hub-legend-empty")).toContainText("Try a player, an event or a year.");
      // Nothing to play is in view: Play This Position is disabled (fix-b 2026-12-04, owner brief; the plan's §4.1 row
      // kept it enabled for the hidden selection, which QA started by accident).
      await expect(page.getByTestId("hub-cta")).toBeDisabled();
      await expect(page.getByTestId("hub-cta-note")).toHaveText("Pick a position from the list to play it.");
      // (debounced: the count and the length only, never the text)
      await telemetry.expect("legend_search", { mode: "local", results: 0, q_len: 3 }, { source: "client" });
      await page.getByTestId("hub-legend-clear").click();
      await expect(hub).toHaveAttribute("data-state", "default");
      await expect(page.getByTestId("hub-legend-option")).toHaveCount(all);

      // Bot: the slider to 1600 is remembered (one debounced PATCH), and is still 1600 after a reload.
      await page.getByTestId("hub-tab-bot").click();
      const slider = page.getByTestId("hub-strength");
      const before = Number(await slider.inputValue());
      const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/api/me/preferences"));
      await slider.focus();
      for (let v = before; v < 1600; v += 400) await page.keyboard.press("ArrowRight");
      for (let v = before; v > 1600; v -= 400) await page.keyboard.press("ArrowLeft");
      await expect(page.getByTestId("hub-strength-value")).toHaveText("1600");
      expect((await saved).status()).toBe(200);
      // A sibling tab of the same browser follows at once (BroadcastChannel) and makes no GET of the preferences.
      // Chromium only: in Playwright's WebKit the second page of the context does not receive the first page's
      // BroadcastChannel messages (it followed through two refetches instead, FIX-1 webkit-iphone run), which says
      // nothing about Safari. The no-GET rule itself is unit-tested (lib/prefs/sync.test.ts).
      if (browserName !== "webkit") {
        const sibling = await page.context().newPage();
        await openHub(sibling, "/play?tab=bot");
        const siblingGets: string[] = [];
        sibling.on("request", (r) => {
          if (r.method() === "GET" && r.url().includes("/api/me/preferences")) siblingGets.push(r.url());
        });
        await expect(sibling.getByTestId("hub-strength-value")).toHaveText("1600");
        const saved2 = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/api/me/preferences"));
        await slider.focus();
        await page.keyboard.press("ArrowRight");
        await expect(sibling.getByTestId("hub-strength-value")).toHaveText("2000");
        expect((await saved2).status()).toBe(200);
        await page.keyboard.press("ArrowLeft");
        await expect(sibling.getByTestId("hub-strength-value")).toHaveText("1600");
        await page.waitForTimeout(1_500);
        expect(siblingGets).toEqual([]);
        await sibling.close();
      } else {
        const saved2 = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/api/me/preferences"));
        await slider.focus();
        await page.keyboard.press("ArrowRight");
        expect((await saved2).status()).toBe(200);
        // Back to 1600, and wait for that PATCH too: a save still in flight at the reload below is aborted, which
        // WebKit reports as a page error ("access control checks").
        const saved3 = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/api/me/preferences"));
        await page.keyboard.press("ArrowLeft");
        expect((await saved3).status()).toBe(200);
      }
      await telemetry.expect("bot_strength_changed", { from: 1600, to: 2000, surface: "hub" }, { source: "client" });

      await page.reload();
      // While /play streams, loading.tsx's skeleton (`play-hub-skeleton`) and the streamed hub can both be
  // in the document until React swaps them (qa-chromium run, 2026-11-19: a strict-mode violation here). Wait for the
  // hydrated hub, then for the skeleton to be gone.
  await expect(page.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
  await expect(page.getByTestId("play-hub-skeleton")).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByTestId("play-hub")).toHaveAttribute("data-tab", "bot");
      await expect(page.getByTestId("hub-strength-value")).toHaveText("1600");

      // The fault hook rides on a re-headered POST (route.continue): Playwright's WebKit never completes that request (the
      // hub stays `creating`; route.fetch + fulfill hangs the same way, FIX-1 webkit-iphone runs), so the two banners are
      // reached on Chromium. They are server answers, the same on every browser; their phone layouts are checked on
      // /dev/ui/play/hub (devices play.spec).
      if (browserName !== "webkit") {
        // 402 → the limit banner (Renew), the CTA disabled. 500 → the error banner, selections kept.
        // Faults through the server's test hook (`x-rc-fault`, lib/api README): the real route answers with its own envelope.
        await page.route("**/api/games", (route) =>
          route.request().method() === "POST"
            ? route.continue({ headers: { ...route.request().headers(), "x-rc-fault": "402", "x-rc-fault-reason": "trial_used" } })
            : route.continue(),
        );
        await page.getByTestId("hub-cta").click();
        await expect(page.getByTestId("play-hub")).toHaveAttribute("data-state", "limit");
        await expect(page.getByTestId("hub-limit")).toContainText("Your membership has ended.");
        await expect(page.getByTestId("renew-primary")).toHaveAttribute("href", /\/pricing\?.*redirect_url=/);
        await expect(page.getByTestId("hub-cta")).toBeDisabled();
        await page.unroute("**/api/games");
        await page.reload();
        // While /play streams, loading.tsx's skeleton (`play-hub-skeleton`) and the streamed hub can both be
    // in the document until React swaps them (qa-chromium run, 2026-11-19: a strict-mode violation here). Wait for the
    // hydrated hub, then for the skeleton to be gone.
    await expect(page.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
    await expect(page.getByTestId("play-hub-skeleton")).toHaveCount(0, { timeout: 30_000 });

        await page.route("**/api/games", (route) =>
          route.request().method() === "POST" ? route.continue({ headers: { ...route.request().headers(), "x-rc-fault": "500" } }) : route.continue(),
        );
        await page.getByTestId("hub-cta").click();
        await expect(page.getByTestId("play-hub")).toHaveAttribute("data-state", "error");
        await expect(page.getByTestId("hub-error")).toContainText("Failed to create game. The server had a problem. Try again.");
        await expect(page.getByTestId("hub-strength-value")).toHaveText("1600");
        await expect(page.getByTestId("play-hub")).toHaveAttribute("data-tab", "bot");
        await telemetry.expect("play_create_failed", { tab: "bot", code: "internal" }, { source: "client" });
        await page.unroute("**/api/games");
      }

      // The Bot CTA creates a real bot game (PLAY-1) and lands on /game/<ref>.
      const created = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/games");
      await page.getByTestId("hub-cta").click();
      expect((await created).status()).toBe(201);
      await expect(page).toHaveURL(/\/game\/[a-z0-9]+$/, { timeout: 60_000 });
      await expect(page.locator('[data-testid="game-board-container"]')).toBeVisible({ timeout: 60_000 });
      // three CTA clicks: the 402, the 500 and this one (one on WebKit)
      await telemetry.expect("play_cta_clicked", { tab: "bot", strength: 1600, rated: false }, { source: "client", count: browserName === "webkit" ? 1 : 3 });
      await resetPrefs(page);
    },
  );
});
