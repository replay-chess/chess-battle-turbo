// The whole arena with four players and a watcher (phase-12 plan §12.3 `arena.spec.ts`, owner test steps 4-8; boards
// V4TournamentLobby `default`, V4TournamentLive `searching | matched | in_game | spectator`, V4TournamentResults
// `default`):
//   - the leased `p12-admin` creates an invite-only arena through ADM-8b; members A-D open the invite link and join
//     through the join card; A's lobby shows each later join (JUST JOINED) within 2 s, without a reload;
//   - the admin starts it (TOU-9a); every lobby becomes the arena in place;
//   - A and B press Find Match → paired → the game page with the strip; then C and D; **zero requests to any
//     tournament URL while searching** (the search is a socket command);
//   - the admin watches the arena: the top board follows a game and the standings change with no reload;
//   - A resigns (B +2); the admin ends the arena while C and D still play; C and D agree a draw after 12 moves (+1
//     each, not an early draw); the arena finalizes: A, B and the watcher move to /results on their own, C and D
//     through [See Results]; B 1st, C 2nd, D 3rd, A 4th, equal to the frozen standings in Postgres;
//   - telemetry from the sink: `tournament_joined {via: "invite"}` ×4 and `tournament_finished` ×4 with each rank
//     (server, per player), `arena_find_match_clicked` and `arena_paired` ×4 (client); every event schema-valid and
//     free of the tournament's name (the fixture's audit).
// Data: rc-p12 `replay` (P8's PUBLISHED positions), the leased p12-admin, members A-D. TH-2 removes the arena.
import { mergeTests } from "@playwright/test";
import { byColor, expect, playLine, test as gameTest, type Seat } from "../../fixtures/games";
import { test as leaseTest } from "../../fixtures/lease";
import {
  ArenaJanitor,
  createArena,
  displayNameOf,
  expectNoReload,
  findMatch,
  gamePoints,
  intoGame,
  liveGameRef,
  markNoReload,
  offerDraw,
  participantRows,
  pastStudy,
  pathOf,
  quietPlies,
  requestsDuring,
  resign,
  tournamentRow,
  watchAcked,
} from "../../fixtures/tournament-helpers";
import { letterEmail } from "../../fixtures/users";
import { signInAdmin } from "../admin/_admin";

const test = mergeTests(gameTest, leaseTest);
const janitor = new ArenaJanitor();
test.afterEach(async ({ request }) => janitor.clean(request));

const TOURNAMENT_URL = /^\/(api\/)?tournament/;

// friend-full plays with A-D too, in other workers, and a player who is in a game gets no match.
test.use({ heldLetters: ["A", "B", "C", "D"] });

test.describe("arena: four players, a watcher, results", { tag: ["@p12", "@smoke"] }, () => {
  test(
    "invite → lobby → arena → two games → end → results, with telemetry",
    { tag: ["@state:V4TournamentLobby.default", "@state:V4TournamentLive.idle", "@state:V4TournamentLive.matched", "@state:V4TournamentLive.searching", "@state:V4TournamentGame.tournament", "@state:V4TournamentGame.over_resign_win", "@state:V4TournamentGame.over_agreement", "@state:V4TournamentLive.in_game", "@state:V4TournamentLive.spectator", "@state:V4TournamentResults.default"] },
    async ({ page, leasePersona, seat, telemetry }) => {
      test.setTimeout(900_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await signInAdmin(page, leasePersona, "/admin");
      const name = `E2E Arena ${Date.now().toString(36)}`;
      telemetry.forbid(name);
      const arena = await createArena(page, { name, startsInMin: 20, visibility: "invite", maxParticipants: 8 });
      janitor.add(arena.slug);

      // The invite link from the admin's lobby (the full URL is the field's title).
      await page.goto(`/t/${arena.slug}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("lobby-screen")).toBeVisible({ timeout: 60_000 });
      const invite = pathOf((await page.getByTestId("invite-link").locator("code").getAttribute("title"))!);
      expect(invite).toMatch(new RegExp(`^/join-tournament/${arena.inviteCode}\\?i=`));

      // A-D join through the join card; A's lobby shows B, C and D with JUST JOINED within 2 s, no reload.
      const a = await seat("A");
      const b = await seat("B");
      const c = await seat("C");
      const d = await seat("D");
      const seats: Record<string, Seat> = { A: a, B: b, C: c, D: d };
      const join = async (s: Seat) => {
        await s.page.goto(invite, { waitUntil: "domcontentloaded" });
        const card = s.page.getByTestId("join-card");
        await expect(card).toHaveAttribute("data-state", "default", { timeout: 60_000 });
        // The card's data-state is in the server HTML: wait for the button's hydration mark before the tap, or the
        // click reaches no handler and the response never comes (verify-1 tests-quality finding 4, regression B).
        await expect(s.page.getByTestId("join-button")).toHaveAttribute("data-hydrated", "", { timeout: 60_000 });
        const res = s.page.waitForResponse((r) => r.url().endsWith(`/api/tournaments/${arena.slug}/participants`) && r.request().method() === "POST", { timeout: 30_000 });
        await s.page.getByTestId("join-button").click();
        expect((await res).status()).toBe(201);
        await expect(card).toHaveAttribute("data-state", "joined", { timeout: 30_000 });
      };
      await join(a);
      await a.page.getByTestId("join-lobby").click();
      await expect(a.page.getByTestId("lobby-screen")).toBeVisible({ timeout: 60_000 });
      await markNoReload(a.page);
      await watchAcked(a);
      for (const s of [b, c, d]) {
        await join(s);
        const fresh = a.page.locator('[data-testid="lobby-player"][data-new]').filter({ hasText: await displayNameOf(letterEmail(s.letter)) });
        await expect(fresh, `${s.letter} in A's lobby within 2 s`).toBeVisible({ timeout: 2_000 });
        await expect(fresh).toContainText("JUST JOINED");
        await s.page.getByTestId("join-lobby").click();
        await expect(s.page.getByTestId("lobby-screen")).toBeVisible({ timeout: 60_000 });
        await markNoReload(s.page);
      }
      await expectNoReload(a.page, "A's lobby");
      expect((await tournamentRow(arena.slug))!.participantCount).toBe(4);
      for (const s of [a, b, c, d]) {
        await telemetry.expect("tournament_joined", { via: "invite" }, { source: "server", distinctId: s.ref, count: 1, timeout: 30_000 });
      }

      // The admin starts the arena: every lobby turns into the arena in place, listing all four.
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("lobby-screen")).toBeVisible({ timeout: 60_000 });
      await page.getByTestId("lobby-start").click();
      await expect(page.getByText("Starting the arena…")).toBeVisible();
      for (const s of [a, b, c, d]) {
        await expect(s.page.getByTestId("arena-screen")).toBeVisible({ timeout: 30_000 });
        await expectNoReload(s.page, `${s.letter}: lobby → arena`);
        await expect(s.page.getByTestId("standing-row")).toHaveCount(4, { timeout: 15_000 });
        await expect(s.page.getByTestId("arena-screen")).toHaveAttribute("data-state", "idle");
      }
      await expect(page.getByTestId("arena-screen")).toBeVisible({ timeout: 30_000 });
      await markNoReload(page);
      expect((await tournamentRow(arena.slug))!.status).toBe("ACTIVE");

      // A and B search and are paired: no tournament request while searching.
      const ab = await requestsDuring([a.page, b.page], TOURNAMENT_URL, async () => {
        await a.page.getByTestId("find-match").click();
        await expect(a.page.getByTestId("pairing-searching")).toContainText(/Finding an opponent/, { timeout: 15_000 });
        await b.page.getByTestId("find-match").click();
        await expect(a.page.getByTestId("pairing-matched")).toContainText(/You play (White|Black) · study starts in 0:0\d/, { timeout: 30_000 });
      });
      expect(ab, "no tournament request while A and B search").toEqual([]);
      const g1 = await liveGameRef(arena.slug);
      await intoGame([a, b], g1);
      // Then C and D.
      const cd = await requestsDuring([c.page, d.page], TOURNAMENT_URL, async () => {
        // Each tap is seen to leave idle before the next one (in e2e-full C stayed "idle": a lost tap is named here).
        await findMatch(c, arena.slug, { navigate: false });
        await findMatch(d, arena.slug, { navigate: false });
        await expect(c.page.getByTestId("arena-screen")).toHaveAttribute("data-state", /matched|in_game/, { timeout: 30_000 });
      });
      expect(cd, "no tournament request while C and D search").toEqual([]);
      const g2 = await liveGameRef(arena.slug, [g1]);
      await intoGame([c, d], g2);
      await telemetry.expect("arena_find_match_clicked", { from_game_over: false }, { source: "client", count: 4, timeout: 30_000 });
      await telemetry.expect("arena_paired", {}, { source: "client", count: 4, timeout: 30_000 });

      // The watcher (admin): the top board follows a game.
      await pastStudy(a, b);
      await pastStudy(c, d);
      const abSides = await byColor(a, b);
      const cdSides = await byColor(c, d);
      await expect(page.getByTestId("top-board-svg")).toBeVisible({ timeout: 30_000 });
      const topLabel = () => page.getByTestId("top-board-svg").getAttribute("aria-label");
      const firstLabel = await topLabel();
      await playLine(abSides, await quietPlies(g1, 2));
      for (const s of [a, b]) await expect(s.page.getByTestId("tournament-strip")).toBeVisible({ timeout: 30_000 });
      const cdLine = await quietPlies(g2, 24);
      await playLine(cdSides, cdLine.slice(0, 4));
      await expect.poll(topLabel, { timeout: 10_000, message: "the top board moved" }).not.toBe(firstLabel);

      // A resigns: B +2; the watcher's standings move with no reload (delta 1).
      await resign(a);
      await b.waitPhase("over_resign_win");
      await expect(b.page.getByTestId("game-result-tournament")).toHaveText(/^\+2 points · 1st of 4 · \d+:\d{2} left in the arena$/, { timeout: 30_000 });
      const bName = await displayNameOf(letterEmail("B"));
      await expect(page.getByTestId("standing-row").filter({ hasText: bName })).toHaveAttribute("data-rank", "1", { timeout: 15_000 });
      expect(await gamePoints(g1)).toMatchObject({ [letterEmail("B").toLowerCase()]: { points: 2 }, [letterEmail("A").toLowerCase()]: { points: 0 } });
      for (const s of [a, b]) {
        await s.page.getByTestId("arena-back").click();
        await expect(s.page.getByTestId("arena-screen")).toBeVisible({ timeout: 60_000 });
      }

      // The admin ends the arena while C and D still play: their game still counts.
      const end = await page.request.post(`/api/tournaments/${arena.slug}/end`, { data: {} });
      expect(end.status(), await end.text()).toBe(200);
      await playLine(cdSides, cdLine.slice(4));
      await offerDraw(cdSides.w);
      await cdSides.b.page.getByTestId("accept-draw").click();
      for (const s of [c, d]) await s.waitPhase("over_agreement");
      await expect(c.page.getByTestId("game-result-tournament")).toHaveText(/^\+1 point · /, { timeout: 30_000 });
      await expect(c.page.getByTestId("game-result-tournament")).not.toContainText("early draw");
      expect(await gamePoints(g2)).toMatchObject({ [letterEmail("C").toLowerCase()]: { points: 1 }, [letterEmail("D").toLowerCase()]: { points: 1 } });

      // Finalized: A, B and the watcher move to /results on their own; C and D through See Results.
      for (const p of [a.page, b.page, page]) await expect(p).toHaveURL(new RegExp(`/t/${arena.slug}/results$`), { timeout: 90_000 });
      await expectNoReload(page, "the watcher's arena → results");
      for (const s of [c, d]) {
        await s.page.getByTestId("arena-see-results").click();
        await expect(s.page).toHaveURL(new RegExp(`/t/${arena.slug}/results$`), { timeout: 60_000 });
      }
      const rows = await participantRows(arena.slug);
      const rankOf = (l: string) => rows.find((r) => r.email === letterEmail(l).toLowerCase())!.finalRank;
      expect([rankOf("B"), rankOf("C"), rankOf("D"), rankOf("A")]).toEqual([1, 2, 3, 4]);
      await expect(b.page.getByTestId("result-summary")).toContainText("1st of 4");
      await expect(b.page.getByTestId("podium")).toContainText(bName);
      await expect(a.page.getByTestId("result-summary")).toContainText("4th of 4");
      for (const [l, rank] of [["B", 1], ["C", 2], ["D", 3], ["A", 4]] as const) {
        await telemetry.expect("tournament_finished", { rank, of: 4 }, { source: "server", distinctId: seats[l]!.ref, count: 1, timeout: 60_000 });
      }
    },
  );
});
