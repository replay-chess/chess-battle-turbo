// The tournaments list (phase-12 plan §12.3 `list.spec.ts`, §4.1, §5.2; boards V4Tournaments `default | free |
// signed_out | trial`, V4TournamentsEmpty):
//   - tabs with the keyboard (←/→ roving focus; the screen's tab and `?tab=` follow); ↑/↓ in the listbox move the
//     selection and `?t=<slug>` follows (replaceState: no navigation); Enter opens the aside's CTA;
//   - an invite-only arena is listed for its participant only (K joined with the code; L is not in it);
//   - a row crosses a phase boundary without a reload: TH-1 puts the lobby's opening 8 s away, the UPCOMING pill turns
//     LOBBY in place;
//   - the gated asides from real users: Q (trial used: `free`, Renew), R (never had a trial: `trial`), signed out;
//   - the empty tabs' copy (no alerts link) on the demo route: an empty catalogue cannot coexist with the P12 seed the
//     other states use (design-states.overrides.json `V4Tournaments.empty`).
// Data: rc-p12 `replay` with the P12 dev seed (live, upcoming and finished rows), arenas made here through ADM-8b by the
// leased p12-admin, members K and L, the read-only Q and R. TH-2 removes the arenas.
import { mergeTests, type Page } from "@playwright/test";
import { signIn } from "../../fixtures/auth";
import { expect, test as gameTest } from "../../fixtures/games";
import type { Telemetry } from "../../fixtures/telemetry";
import { test as leaseTest } from "../../fixtures/lease";
import { ArenaJanitor, createArena, joinArena, markNoReload, expectNoReload, shiftArena } from "../../fixtures/tournament-helpers";
import { letterEmail } from "../../fixtures/users";
import { signInAdmin } from "../admin/_admin";

const test = mergeTests(gameTest, leaseTest);
const janitor = new ArenaJanitor();
test.afterEach(async ({ request }) => janitor.clean(request));

/**
 * The list, revealed and interactive: the streamed boundary is shown (React reveals it once its stylesheet loaded; until
 * then the screen sits in a hidden container, out of the tab order) and hydrated (`tournaments_viewed` fires from an
 * effect).
 */
async function openList(page: Page, tab: "live" | "upcoming" | "finished", telemetry?: Telemetry): Promise<void> {
  await page.goto(`/tournaments?tab=${tab}`, { waitUntil: "domcontentloaded" });
  const screen = page.getByTestId("tournaments-screen");
  await expect(screen).toHaveAttribute("data-state", /default|empty/, { timeout: 60_000 });
  await expect(screen).toBeVisible({ timeout: 60_000 });
  if (telemetry) await telemetry.expect("tournaments_viewed", { tab }, { source: "client", timeout: 60_000 });
}

const searchOf = (page: Page) => new URL(page.url()).searchParams;

test.describe("tournaments list", { tag: ["@p12"] }, () => {
  test("keyboard: tabs, the listbox selection in ?t, Enter opens the CTA", { tag: ["@state:V4Tournaments.default"] }, async ({ seat, telemetry }) => {
    test.setTimeout(240_000);
    const k = await seat("K");
    await openList(k.page, "live", telemetry);
    const screen = k.page.getByTestId("tournaments-screen");
    await markNoReload(k.page);
    // Tabs: focus Live, → Upcoming, → Finished, ← Upcoming.
    await k.page.getByTestId("tab-live").focus();
    await k.page.keyboard.press("ArrowRight");
    await expect(screen).toHaveAttribute("data-tab", "upcoming");
    await expect(k.page.getByTestId("tab-upcoming")).toBeFocused();
    await k.page.keyboard.press("ArrowRight");
    await expect(screen).toHaveAttribute("data-tab", "finished");
    await k.page.keyboard.press("ArrowLeft");
    await expect(screen).toHaveAttribute("data-tab", "upcoming");
    await expect.poll(() => searchOf(k.page).get("tab")).toBe("upcoming");
    await telemetry.expect("tournaments_viewed", { tab: "upcoming", signed_in: true }, { source: "client", timeout: 30_000 });

    // The listbox: ↓ moves the selection; ?t follows without a navigation.
    await expect(screen).toHaveAttribute("data-state", "default", { timeout: 30_000 });
    const rows = k.page.getByTestId("tournament-row");
    // The seed's upcoming arenas are relative to the seed's run ("starts in 8 min"): a long suite reaches this spec
    // hours after the seed (e2e-full: ~2 h, REGRESSION-3), when fewer than two may still be upcoming. The finished tab
    // always holds the seed's finished arenas, so the listbox part then runs there (→ from Upcoming, same keys).
    if ((await rows.count()) < 2) {
      await k.page.getByTestId("tab-upcoming").focus();
      await k.page.keyboard.press("ArrowRight");
      await expect(screen).toHaveAttribute("data-tab", "finished");
      await expect(screen).toHaveAttribute("data-state", "default", { timeout: 30_000 });
      await expect.poll(() => searchOf(k.page).get("tab")).toBe("finished");
    }
    await expect.poll(() => rows.count(), { message: "the tab has at least two rows", timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    const listbox = k.page.getByTestId("tournaments-listbox");
    await listbox.focus();
    const firstSlug = await k.page.locator('[data-testid="tournament-row"][aria-selected="true"]').getAttribute("data-slug");
    await k.page.keyboard.press("ArrowDown");
    const second = rows.nth(1);
    await expect(second).toHaveAttribute("aria-selected", "true");
    const secondSlug = (await second.getAttribute("data-slug"))!;
    expect(secondSlug).not.toBe(firstSlug);
    await expect.poll(() => searchOf(k.page).get("t")).toBe(secondSlug);
    await expect(listbox).toHaveAttribute("aria-activedescendant", `tn-opt-${secondSlug}`);
    await expect(k.page.getByTestId("tournament-aside")).toHaveAttribute("data-slug", secondSlug);
    await telemetry.expect("tournament_selected", { slug: secondSlug }, { source: "client", timeout: 30_000 });
    await k.page.keyboard.press("ArrowUp");
    await expect(rows.first()).toHaveAttribute("aria-selected", "true");
    await expectNoReload(k.page, "keyboard selection");

    // Enter: the aside's CTA (its href).
    const cta = (await k.page.getByTestId("tournament-aside").getByTestId("aside-cta").getAttribute("href"))!;
    await listbox.focus();
    await k.page.keyboard.press("Enter");
    await expect(k.page).toHaveURL(new RegExp(`${cta.replace(/[?]/g, "\\?")}`), { timeout: 60_000 });
    await telemetry.expect("tournament_cta_clicked", {}, { source: "client", timeout: 30_000 });
  });

  test("invite-only: listed for its participant only; a phase flips in place at the boundary", async ({ page, leasePersona, seat }) => {
    test.setTimeout(300_000);
    await signInAdmin(page, leasePersona, "/admin");
    const tag = Date.now().toString(36);
    const invite = await createArena(page, { name: `E2E Invite Only ${tag}`, visibility: "invite", startsInMin: 90 });
    janitor.add(invite.slug);
    const k = await seat("K");
    const l = await seat("L");
    expect(await joinArena(k.page, invite.slug, invite.inviteCode)).toBe(201);
    await openList(k.page, "upcoming");
    const kRow = k.page.locator(`[data-testid="tournament-row"][data-slug="${invite.slug}"]`);
    await expect(kRow).toBeVisible({ timeout: 30_000 });
    await expect(kRow.getByTestId("row-registered")).toBeVisible();
    await openList(l.page, "upcoming");
    await expect(l.page.getByTestId("tournament-row").first()).toBeVisible({ timeout: 30_000 });
    await expect(l.page.locator(`[data-testid="tournament-row"][data-slug="${invite.slug}"]`), "not listed for a member who did not join").toHaveCount(0);
    const api = await l.page.request.get("/api/tournaments?tab=upcoming&limit=50");
    expect(await api.text(), "TOU-1 never lists an invite-only arena").not.toContain(invite.slug);

    // Phase boundary: a public arena whose lobby opens 8 s from now (start = +60 min + 8 s).
    const pub = await createArena(page, { name: `E2E Boundary ${tag}`, startsInMin: 90 });
    janitor.add(pub.slug);
    await shiftArena(page.request, pub.slug, { startsInSec: 60 * 60 + 8 });
    await openList(l.page, "upcoming");
    const pill = l.page.locator(`[data-testid="tournament-row"][data-slug="${pub.slug}"]`).getByTestId("tournament-pill");
    await expect(pill).toHaveAttribute("data-phase", "upcoming", { timeout: 30_000 });
    await markNoReload(l.page);
    await expect(pill).toHaveAttribute("data-phase", "lobby", { timeout: 20_000 });
    await expect(pill).toHaveText("LOBBY");
    await expectNoReload(l.page, "the pill flipped in place");
  });

  test(
    "gated asides from real users: Q (free), R (trial), signed out; the empty tabs' copy",
    { tag: ["@state:V4Tournaments.free", "@state:V4Tournaments.trial", "@state:V4Tournaments.signed_out", "@demo:V4Tournaments.empty", "@demo:V4TournamentsEmpty"] },
    async ({ browser }) => {
      test.setTimeout(240_000);
      const baseURL = test.info().project.use.baseURL;
      for (const [who, note] of [
        ["Q", /renew/i],
        ["R", /trial/i],
        [null, /sign in/i],
      ] as const) {
        const ctx = await browser.newContext({ baseURL });
        try {
          const p = await ctx.newPage();
          if (who) await signIn(p, letterEmail(who), "", { onboarding: "as-is", landing: "/tournaments" });
          await openList(p, "upcoming");
          const gate = p.getByTestId("tournament-aside").getByTestId("aside-gate");
          await expect(gate, `${who ?? "signed out"}: the gated aside`).toBeVisible({ timeout: 30_000 });
          await expect(gate.getByTestId("aside-cta")).toHaveText(note);
        } finally {
          await ctx.close();
        }
      }
      // Empty tabs (demo route): the copy, no alerts link.
      const ctx = await browser.newContext({ baseURL });
      try {
        const p = await ctx.newPage();
        for (const [tab, title] of [
          ["live", "No tournaments right now"],
          ["upcoming", "Nothing scheduled yet"],
          ["finished", "No finished tournaments"],
        ] as const) {
          await p.goto(`/dev/ui/tournaments?screen=list&state=empty&tab=${tab}`, { waitUntil: "domcontentloaded" });
          const empty = p.getByTestId("tournaments-empty");
          await expect(empty).toContainText(title, { timeout: 60_000 });
          await expect(empty).toContainText("New arenas open most evenings.");
          await expect(empty.getByRole("link", { name: /alert/i })).toHaveCount(0);
        }
      } finally {
        await ctx.close();
      }
    },
  );
});
