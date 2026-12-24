// The lobby (phase-12 plan §12.3 `lobby.spec.ts`, §4.3, §5.4; board V4TournamentLobby `joined | not_joined | host |
// started`), on arenas the leased p12-admin (the host) creates through ADM-8b:
//   - the countdown decreases monotonically; a join shows JUST JOINED that fades after 6 s; the not-joined viewer's
//     footer and [Join] (`not_joined`);
//   - Leave → "You left the tournament", the row is gone in Postgres and the viewer's P10 start reminder is no longer
//     pending (skipped);
//   - TH-1 moves the start to 5 minutes away → "{name} starts in 5 minutes" on the players' lobbies (the app-wide
//     listener, no reload);
//   - the host starts early from the lobby (`host`) → "Starting the arena…" → the players' lobbies become the arena;
//   - the admin cancels another arena (ADM-8e) → the player's lobby goes to /tournaments?cancelled=<slug> with the toast.
// Data: rc-p12 `replay`, the leased p12-admin, members K, L and J. TH-2 removes the arenas.
import { mergeTests } from "@playwright/test";
import { expect, test as gameTest, type Seat } from "../../fixtures/games";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { ArenaJanitor, createArena, displayNameOf, expectNoReload, joinArena, markNoReload, participantRows, shiftArena, tournamentRow, watchAcked } from "../../fixtures/tournament-helpers";
import { letterEmail } from "../../fixtures/users";
import { signInAdmin } from "../admin/_admin";

const test = mergeTests(gameTest, leaseTest);
const janitor = new ArenaJanitor();
test.afterEach(async ({ request }) => janitor.clean(request));

/** The countdown as seconds ("12:04" → 724, "1:02:03" → 3723). */
const secondsOf = (t: string): number => {
  const parts = (/(\d+(?::\d{2}){1,2})/.exec(t)?.[1] ?? "").split(":").map(Number);
  return parts.reduce((s, n) => s * 60 + n, 0);
};

/** The P10 start reminder of `email` for the arena (its pending channels). */
async function reminderOf(email: string, tournamentId: string): Promise<{ push: string; email: string } | null> {
  const rows = await withE2eDb((db) =>
    db.$queryRawUnsafe<{ push: string; email: string }[]>(
      `SELECT n."pushStatus"::text AS push, n."emailStatus"::text AS email FROM notifications n JOIN users u ON u.id = n."userId"
        WHERE lower(u.email) = lower($1) AND n.kind::text = 'TOURNAMENT_STARTING' AND (n.data->>'tournamentId' = $2 OR n."dedupeKey" LIKE '%' || $3 || '%')
        ORDER BY n.id DESC LIMIT 1`,
      email,
      tournamentId,
      `:${tournamentId}`,
    ),
  );
  return rows[0] ?? null;
}

async function openLobby(s: Seat, slug: string): Promise<void> {
  await s.page.goto(`/t/${slug}`, { waitUntil: "domcontentloaded" });
  await expect(s.page.getByTestId("lobby-screen")).toBeVisible({ timeout: 60_000 });
}

test.describe("lobby", { tag: ["@p12"] }, () => {
  test(
    "countdown, JUST JOINED fades, leave, the T−5 toast, the host starts early",
    { tag: ["@state:V4TournamentLobby.joined", "@state:V4TournamentLobby.not_joined", "@state:V4TournamentLobby.host", "@state:V4TournamentLobby.started"] },
    async ({ page, leasePersona, seat, telemetry }) => {
      test.setTimeout(420_000);
      await signInAdmin(page, leasePersona, "/admin");
      const name = `E2E Lobby ${Date.now().toString(36)}`;
      telemetry.forbid(name);
      const arena = await createArena(page, { name, startsInMin: 20 });
      janitor.add(arena.slug);
      const k = await seat("K");
      const l = await seat("L");
      const j = await seat("J");

      // K joins and watches the countdown fall.
      expect(await joinArena(k.page, arena.slug)).toBe(201);
      await openLobby(k, arena.slug);
      await expect(k.page.getByTestId("lobby-me-line")).toContainText("You’re in");
      await markNoReload(k.page);
      await watchAcked(k);
      const ticks: number[] = [];
      for (let i = 0; i < 4; i += 1) {
        ticks.push(secondsOf(await k.page.getByTestId("lobby-timer").innerText()));
        await k.page.waitForTimeout(1_100);
      }
      // Monotonic: never up, and down overall (a busy machine can paint one second late, so one step may repeat).
      for (let i = 1; i < ticks.length; i += 1) expect(ticks[i], `countdown ${ticks.join(" → ")}`).toBeLessThanOrEqual(ticks[i - 1]!);
      expect(ticks.at(-1)!, `countdown ${ticks.join(" → ")}`).toBeLessThan(ticks[0]!);

      // J, not joined: the footer and Join.
      await openLobby(j, arena.slug);
      await expect(j.page.getByTestId("lobby-screen")).toContainText("You haven’t joined yet");
      await expect(j.page.getByTestId("lobby-join")).toBeVisible();

      // L joins: K sees JUST JOINED, gone after 6 s.
      expect(await joinArena(l.page, arena.slug)).toBe(201);
      const lRow = k.page.getByTestId("lobby-player").filter({ hasText: await displayNameOf(letterEmail("L")) });
      await expect(lRow).toContainText("JUST JOINED", { timeout: 2_000 });
      await expect(lRow).not.toContainText("JUST JOINED", { timeout: 9_000 });
      await expect(lRow).not.toHaveAttribute("data-new", /.*/);
      await expectNoReload(k.page, "K's lobby");

      // J joins from the lobby, then leaves: the toast, the row gone, the reminder no longer pending.
      await j.page.getByTestId("lobby-join").click();
      await expect(j.page.getByTestId("lobby-me-line")).toContainText("You’re in", { timeout: 30_000 });
      const before = await reminderOf(letterEmail("J"), arena.id);
      await j.page.getByTestId("lobby-leave").click();
      const confirm = j.page.getByRole("alertdialog").or(j.page.getByRole("dialog"));
      if (await confirm.isVisible().catch(() => false)) await confirm.getByRole("button", { name: /^Leave/ }).click();
      await expect(j.page.getByText("You left the tournament")).toBeVisible({ timeout: 30_000 });
      expect((await participantRows(arena.slug)).map((r) => r.email)).not.toContain(letterEmail("J").toLowerCase());
      await telemetry.expect("tournament_left", { from: "lobby" }, { source: "client", timeout: 30_000 });
      if (before) {
        const after = await reminderOf(letterEmail("J"), arena.id);
        expect([after?.push, after?.email], "the start reminder is skipped after leaving").not.toContain("PENDING");
      }

      // Five minutes before the start: the toast on K and L (TH-1).
      await openLobby(l, arena.slug);
      await shiftArena(page.request, arena.slug, { startsInSec: 5 * 60 + 8 });
      for (const s of [k, l]) await expect(s.page.getByText(`${name} starts in 5 minutes`)).toBeVisible({ timeout: 45_000 });

      // The host starts early from the lobby.
      await page.goto(`/t/${arena.slug}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("lobby-screen")).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("lobby-start")).toBeVisible();
      await page.getByTestId("lobby-start").click();
      await expect(page.getByText("Starting the arena…")).toBeVisible();
      for (const s of [k, l]) await expect(s.page.getByTestId("arena-screen")).toBeVisible({ timeout: 30_000 });
      await expectNoReload(k.page, "K: lobby → arena");
      expect((await tournamentRow(arena.slug))!.status).toBe("ACTIVE");
    },
  );

  for (const when of ["watching", "loading"] as const) {
    test(`the admin cancels while the lobby is ${when}: the lobby goes to the list with the toast`, async ({ page, leasePersona, seat }) => {
      test.setTimeout(240_000);
      await signInAdmin(page, leasePersona, "/admin");
      const arena = await createArena(page, { name: `E2E Cancel ${Date.now().toString(36)}`, startsInMin: 30 });
      janitor.add(arena.slug);
      const k = await seat("K");
      expect(await joinArena(k.page, arena.slug)).toBe(201);
      await openLobby(k, arena.slug);
      // `watching`: the room's watch is acknowledged, so the socket's `tournament:cancelled` moves the page. `loading`:
      // the cancel lands while the page is still connecting, so the watch answers not_found and the refetched snapshot
      // (cancelled) moves it (regression: watch-races-cancel).
      if (when === "watching") await watchAcked(k);
      const res = await page.request.post(`/api/admin/tournaments/${arena.slug}/cancel`, { data: { reason: "E2E lobby cancel" } });
      expect(res.status(), await res.text()).toBe(200);
      await expect(k.page).toHaveURL(new RegExp(`/tournaments\\?cancelled=${arena.slug}`), { timeout: 30_000 });
      await expect(k.page.getByText(/This tournament was cancelled/)).toBeVisible({ timeout: 15_000 });
      expect((await tournamentRow(arena.slug))!.status).toBe("CANCELLED");
      // A hard load of the cancelled tournament lands on the list with the same explanation (verify-1 UI finding 7).
      await k.page.goto(`/t/${arena.slug}`, { waitUntil: "domcontentloaded" });
      await expect(k.page).toHaveURL(new RegExp(`/tournaments\\?cancelled=${arena.slug}`), { timeout: 30_000 });
      // fix-r16 item 4: a notice on the page that outlives the toast (the dev tester saw none after the toast went).
      const notice = k.page.getByTestId("tournaments-cancelled-notice");
      await expect(notice).toContainText("This tournament was cancelled.", { timeout: 30_000 });
      await k.page.waitForTimeout(10_000);
      await expect(notice).toBeVisible();
      await notice.getByRole("button", { name: "Dismiss" }).click();
      await expect(notice).toHaveCount(0);
      expect(new URL(k.page.url()).searchParams.has("cancelled"), "Dismiss drops ?cancelled").toBe(false);
    });
  }

  // fix-r16 item 4 (P12 dev tester pass: "Minified React error #418" on /t/<slug> signed out). A viewer without a stored
  // time zone had the start time formatted in the server's zone in the HTML and in the browser's in hydration. A browser
  // in another zone than this server must see no hydration error, and then its own local time.
  test("signed out in another time zone: no hydration error, the start time in the browser's zone", async ({ page, browser, leasePersona }) => {
    test.setTimeout(180_000);
    await signInAdmin(page, leasePersona, "/admin");
    const arena = await createArena(page, { name: `E2E Zone ${Date.now().toString(36)}`, startsInMin: 40 });
    janitor.add(arena.slug);
    const serverZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const zone = serverZone === "Pacific/Honolulu" ? "Asia/Kathmandu" : "Pacific/Honolulu";
    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, timezoneId: zone });
    try {
      const p = await ctx.newPage();
      const problems: string[] = [];
      p.on("pageerror", (e) => problems.push(e.message));
      p.on("console", (m) => {
        if (m.type() === "error" && /418|hydrat|did not match/i.test(m.text())) problems.push(m.text());
      });
      await p.goto(`/t/${arena.slug}`, { waitUntil: "load" });
      const timer = p.getByTestId("lobby-timer");
      await expect(timer).toBeVisible({ timeout: 60_000 });
      const snap = (await (await p.request.get(`/api/tournaments/${arena.slug}`)).json()) as { data: { tournament: { startsAt: string } } };
      const local = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone }).format(new Date(snap.data.tournament.startsAt));
      await expect(p.getByTestId("lobby-countdown")).toContainText(local, { timeout: 15_000 });
      await p.waitForTimeout(1_500);
      expect(problems, "no hydration error").toEqual([]);
    } finally {
      await ctx.close();
    }
  });
});

