// Keyboard only (phase-12 plan §12.3 `keyboard.spec.ts`, §4.1/§4.3/§4.4 "Keyboard"; was manual step 5): member H goes
// list (↑/↓ to the arena, Enter) → join (Tab to Join, Enter; Tab to Go to the Lobby, Enter) → lobby (`C` copies the
// invite link) → arena (`F` searches, Esc cancels, `F` again, Enter on the match card) → game → results (Tab to the
// card's way out, Enter), never clicking, and every focused control shows a visible focus (`:focus-visible` with a
// non-empty outline or ring). The other player (I), the start and the end are driven around H: the admin starts and
// ends the arena through TOU-9a/9b, I joins through TOU-4a and presses Find Match; nobody moves, so P2's first-move
// window aborts the game (no points; H's card then leads to the results once the arena is finalized).
// Data: rc-p12 `replay`, the leased p12-admin, members H and I. TH-2 removes the arena.
import { mergeTests, type Locator, type Page } from "@playwright/test";
import { expect, test as gameTest } from "../../fixtures/games";
import { test as leaseTest } from "../../fixtures/lease";
import { ArenaJanitor, createArena, findMatch, joinArena, liveGameRef, startArena } from "../../fixtures/tournament-helpers";
import { signInAdmin } from "../admin/_admin";

const test = mergeTests(gameTest, leaseTest);
const janitor = new ArenaJanitor();
test.afterEach(async ({ request }) => janitor.clean(request));

/** Tab (forward) until `target` has the focus; then the focus must be visible. */
async function tabTo(page: Page, target: Locator, label: string, max = 80): Promise<void> {
  const seen: string[] = [];
  for (let i = 0; i < max; i += 1) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) {
      await expectFocusVisible(page, label);
      return;
    }
    await page.keyboard.press("Tab");
    seen.push(
      await page.evaluate(() => {
        const a = document.activeElement;
        return a ? `${a.tagName.toLowerCase()}${a.getAttribute("data-testid") ? `#${a.getAttribute("data-testid")}` : ""}${a.getAttribute("aria-label") ? `[${a.getAttribute("aria-label")}]` : ""}` : "none";
      }),
    );
  }
  throw new Error(`${label}: not reached with ${max} Tab presses; focus went ${seen.join(" → ")}`);
}

/** The focused element matches :focus-visible and draws an outline or a ring. */
async function expectFocusVisible(page: Page, label: string): Promise<void> {
  const f = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const cs = getComputedStyle(el);
    return {
      visible: el.matches(":focus-visible"),
      outline: cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0,
      ring: cs.boxShadow !== "none" && cs.boxShadow !== "",
      what: `${el.tagName.toLowerCase()}[data-testid=${el.getAttribute("data-testid") ?? ""}]`,
    };
  });
  expect(f, `${label}: something has the focus`).not.toBeNull();
  expect(f!.visible, `${label}: ${f!.what} is :focus-visible`).toBe(true);
  expect(f!.outline || f!.ring, `${label}: ${f!.what} draws a focus outline or ring`).toBe(true);
}

test.describe("tournaments with the keyboard only", { tag: ["@p12"] }, () => {
  test("list → join → lobby (C) → arena (F, Esc, F, Enter) → game → results", { tag: ["@state:V4TournamentGame.over_aborted", "@state:V4TournamentResults.no_games"] }, async ({ page, leasePersona, seat, telemetry }) => {
    test.setTimeout(480_000);
    await signInAdmin(page, leasePersona, "/admin");
    // Upcoming (the lobby opens an hour before the start): the list's CTA for a member who has not joined is Join.
    const arena = await createArena(page, { name: `E2E Keys ${Date.now().toString(36)}`, startsInMin: 90 });
    janitor.add(arena.slug);
    const h = await seat("H", { contextOptions: { permissions: ["clipboard-read", "clipboard-write"] } });
    const hp = h.page;

    // List: ↓ to the arena in the Upcoming tab, Enter opens its CTA (the join page).
    await hp.goto("/tournaments?tab=upcoming", { waitUntil: "domcontentloaded" });
    await expect(hp.getByTestId("tournaments-screen")).toHaveAttribute("data-state", "default", { timeout: 60_000 });
    // Revealed (the streamed boundary waits for its stylesheet; hidden content is out of the tab order) and hydrated.
    await expect(hp.getByTestId("tournaments-listbox")).toBeVisible({ timeout: 60_000 });
    await telemetry.expect("tournaments_viewed", { tab: "upcoming" }, { source: "client", timeout: 60_000 });
    const listbox = hp.getByTestId("tournaments-listbox");
    // Into the page the keyboard way: the skip link (the first Tab stop), Enter, then Tab into the content.
    await tabTo(hp, hp.locator("a#skip-link, [data-testid='skip-link']").first(), "the skip link");
    await hp.keyboard.press("Enter");
    await tabTo(hp, listbox, "the listbox");
    // `I` opens the invite paste dialog with the field focused; Esc closes it and focus goes back to the list
    // (WCAG 2.4.3; verify-1 UI finding 6).
    await hp.keyboard.press("i");
    await expect(hp.getByTestId("invite-paste")).toBeVisible();
    await expect(hp.getByTestId("invite-paste-input")).toBeFocused();
    // The `I` itself never lands in the field (verify-2 UI finding 1): a bare code typed or pasted stays exactly that.
    await expect(hp.getByTestId("invite-paste-input")).toHaveValue("");
    const code = arena.inviteCode!;
    await hp.keyboard.type(code);
    await expect(hp.getByTestId("invite-paste-input")).toHaveValue(code);
    await hp.keyboard.press("Escape");
    await expect(hp.getByTestId("invite-paste")).toHaveCount(0);
    await expect(listbox).toBeFocused();
    const aside = hp.getByTestId("tournament-aside");
    for (let i = 0; i < 60 && (await aside.getAttribute("data-slug")) !== arena.slug; i += 1) await hp.keyboard.press("ArrowDown");
    await expect(aside).toHaveAttribute("data-slug", arena.slug);
    await hp.keyboard.press("Enter");
    await expect(hp).toHaveURL(new RegExp(`/t/${arena.slug}/join`), { timeout: 60_000 });

    // Join: Tab to Join, Enter; Tab to Go to the Lobby, Enter.
    const card = hp.getByTestId("join-card");
    await expect(card).toHaveAttribute("data-state", "default", { timeout: 60_000 });
    await expect(card).toBeVisible();
    await telemetry.expect("tournament_invite_opened", {}, { source: "client", timeout: 60_000 });
    await tabTo(hp, hp.getByTestId("join-button"), "Join");
    await hp.keyboard.press("Enter");
    await expect(card).toHaveAttribute("data-state", "joined", { timeout: 30_000 });
    await tabTo(hp, hp.getByTestId("join-lobby"), "Go to the Lobby");
    await hp.keyboard.press("Enter");
    await expect(hp.getByTestId("lobby-screen")).toBeVisible({ timeout: 60_000 });
    await telemetry.expect("tournament_lobby_viewed", { joined: true }, { source: "client", timeout: 60_000 });

    // Lobby: C copies the invite link.
    await hp.locator("body").press("c");
    await expect(hp.getByText("Invite link copied")).toBeVisible({ timeout: 10_000 });
    expect(await hp.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`/join-tournament/${arena.inviteCode}`));

    // The admin starts; I is the other player.
    const i = await seat("I");
    expect(await joinArena(i.page, arena.slug)).toBe(201);
    await startArena(page, arena.slug);
    const arenaScreen = hp.getByTestId("arena-screen");
    await expect(arenaScreen).toBeVisible({ timeout: 30_000 });

    // Arena: F searches, Esc cancels, F again; I's Find Match pairs them; Enter on the match card opens the game.
    await expect(hp.getByTestId("find-match")).toBeEnabled({ timeout: 30_000 });
    await hp.locator("body").press("f");
    await expect(arenaScreen).toHaveAttribute("data-state", "searching", { timeout: 15_000 });
    await hp.locator("body").press("Escape");
    await expect(arenaScreen).toHaveAttribute("data-state", "idle", { timeout: 15_000 });
    // find_match allows one command per 2 s (TOURNAMENT_FIND_MATCH_RATE): F at once is refused `rate_limited`, and Find
    // Match stays disabled until the ack's `retryAfterMs` has passed (plan §5.4; verify-1-cycle-2 plan 5); then F searches.
    await hp.locator("body").press("f");
    await expect(arenaScreen).toHaveAttribute("data-find-refusal", "rate_limited", { timeout: 15_000 });
    await expect(hp.getByTestId("find-match")).toBeDisabled();
    await expect(hp.getByTestId("find-match")).toHaveAttribute("aria-describedby", "tn-pair-cool");
    await expect(hp.getByTestId("find-match")).toBeEnabled({ timeout: 5_000 });
    await hp.locator("body").press("f");
    await expect(arenaScreen).toHaveAttribute("data-state", "searching", { timeout: 15_000 });
    await findMatch(i, arena.slug);
    await expect(arenaScreen).toHaveAttribute("data-state", "matched", { timeout: 30_000 });
    await hp.locator("body").press("Enter");
    const ref = await liveGameRef(arena.slug);
    await expect(hp).toHaveURL(new RegExp(`/game/${ref}`), { timeout: 30_000 });
    await expect(i.page).toHaveURL(new RegExp(`/game/${ref}`), { timeout: 60_000 });

    // Nobody moves: the study and the first-move window run out and P2 aborts the game (no points); the admin ends the
    // arena; H's card leads to the results with the keyboard.
    await h.waitPhase("over_aborted", 150_000);
    const end = await page.request.post(`/api/tournaments/${arena.slug}/end`, { data: {} });
    expect(end.status(), await end.text()).toBe(200);
    const out = hp.getByTestId("arena-see-results").or(hp.getByTestId("arena-back"));
    await expect(out.first()).toBeVisible({ timeout: 60_000 });
    await tabTo(hp, out.first(), "the card's way out");
    await hp.keyboard.press("Enter");
    await expect(hp).toHaveURL(new RegExp(`/t/${arena.slug}/results$`), { timeout: 90_000 });
    await expect(hp.getByTestId("results-screen")).toHaveAttribute("data-state", "no_games", { timeout: 60_000 });
    await tabTo(hp, hp.getByTestId("results-screen").getByRole("link").first(), "results");
  });
});
