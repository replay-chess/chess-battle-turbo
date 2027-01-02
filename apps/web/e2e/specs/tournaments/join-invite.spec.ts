// Join from an invite link (phase-12 plan §12.3 `join-invite.spec.ts`, §4.2, §5.3; board V4TournamentJoin `default |
// joined | full | closed | not_found | paywalled | trial | signed_out`), every state from arenas the leased p12-admin
// creates through ADM-8b:
//   - `default` → Join → `joined` (member E) through the short link `/join-tournament/<code>?i=<tag>` → `/t/<slug>/join`;
//     the inviter line ("You're invited by <admin>") shows only with a valid tag: a flipped tag character or no tag
//     shows the card without it;
//   - `full`: a cap-2 arena with F and G in it; H sees "Tournament Full. All 2 places are taken.";
//   - `closed`: a started arena whose late entry ended (TH-1 `lateJoinInSec < 0`); I sees "Registration Closed…";
//   - `not_found`: a bad code (the short link and `/t/<slug>/join?c=<bad>`);
//   - `paywalled` for Q (trial used): [Renew and Join · $n a Month] with the D18 target that returns here with
//     `autojoin=1`; `trial` for R (never had one): [Start 7-Day Free Trial and Join] with the same return. Q and R are
//     read-only users, so nothing is bought: the checkout itself is join-renew.spec.ts (a leased lapsed persona);
//   - signed out → [Sign In to Join] → the sign-in page names this join page as its return → after signing in as J the
//     join page is back (autojoin=1) and J is a participant.
// Data: rc-p12 `replay`, the leased p12-admin, members E-J, the read-only Q and R. TH-2 removes the arenas.
import { mergeTests } from "@playwright/test";
import { noindexFor } from "../../../lib/auth/route-classes/rules";
import { signIn } from "../../fixtures/auth";
import { expect, test as gameTest } from "../../fixtures/games";
import { test as leaseTest } from "../../fixtures/lease";
import {
  ArenaJanitor,
  createArena,
  displayNameOf,
  joinArena,
  participantRows,
  pathOf,
  shiftArena,
  startArena,
  tournamentRow,
} from "../../fixtures/tournament-helpers";
import { withE2eDb } from "../../fixtures/db";
import { letterEmail } from "../../fixtures/users";
import { signInAdmin } from "../admin/_admin";
import { waitHydrated } from "../onboarding/_lib/p04";

const test = mergeTests(gameTest, leaseTest);
const janitor = new ArenaJanitor();
test.afterEach(async ({ request }) => janitor.clean(request));

async function inviteOf(page: import("@playwright/test").Page, slug: string): Promise<string> {
  // A page that has just joined from the invite may still finish its own navigation to the join URL (WebKit:
  // "interrupted by another navigation", REGRESSION-3): go again once that one has landed.
  for (let attempt = 0; ; attempt += 1) {
    try {
      await page.goto(`/t/${slug}`, { waitUntil: "domcontentloaded" });
      break;
    } catch (err) {
      if (attempt >= 2 || !/interrupted by another navigation/.test(String(err))) throw err;
      await page.waitForLoadState("domcontentloaded");
    }
  }
  await expect(page.getByTestId("invite-link")).toBeVisible({ timeout: 60_000 });
  return pathOf((await page.getByTestId("invite-link").locator("code").getAttribute("title"))!);
}

test.describe("join from invite", { tag: ["@p12", "@smoke"] }, () => {
  test(
    "default → joined; the inviter line only with a valid tag; not_found",
    { tag: ["@state:V4TournamentJoin.default", "@state:V4TournamentJoin.joined", "@state:V4TournamentJoin.not_found"] },
    async ({ page, leasePersona, seat, telemetry }) => {
      test.setTimeout(300_000);
      const admin = await signInAdmin(page, leasePersona, "/admin");
      const adminName = await displayNameOf(admin.email);
      const name = `E2E Invite ${Date.now().toString(36)}`;
      telemetry.forbid(name);
      const arena = await createArena(page, { name, visibility: "invite", startsInMin: 25 });
      janitor.add(arena.slug);
      const invite = await inviteOf(page, arena.slug);
      const tag = new URL(invite, "http://x").searchParams.get("i")!;
      expect(tag, "the link carries the inviter tag").toBeTruthy();

      const e = await seat("E");
      await e.page.goto(invite, { waitUntil: "domcontentloaded" });
      await expect(e.page).toHaveURL(new RegExp(`/t/${arena.slug}/join\\?c=${arena.inviteCode}&i=`), { timeout: 60_000 });
      const card = e.page.getByTestId("join-card");
      await expect(card).toHaveAttribute("data-state", "default", { timeout: 60_000 });
      await expect(card).toContainText(`You’re invited by ${adminName}`);
      const cd = await e.page.getByTestId("join-countdown").innerText();
      await expect.poll(() => e.page.getByTestId("join-countdown").innerText(), { timeout: 5_000 }).not.toBe(cd);
      await telemetry.expect("tournament_invite_opened", {}, { source: "client", timeout: 30_000 });

      // A flipped tag character, and no tag: the same card without the inviter line.
      const flipped = `${tag.slice(0, -1)}${tag.endsWith("A") ? "B" : "A"}`;
      for (const q of [`c=${arena.inviteCode}&i=${flipped}`, `c=${arena.inviteCode}`]) {
        await e.page.goto(`/t/${arena.slug}/join?${q}`, { waitUntil: "domcontentloaded" });
        await expect(card).toHaveAttribute("data-state", "default", { timeout: 60_000 });
        await expect(card).not.toContainText("You’re invited by");
      }

      // An outside link carrying `autojoin=1` (no armed marker from a gated CTA in this tab) shows the Join button and
      // joins nobody (D-P12-24; verify-1-cycle-2 tests-quality 3).
      await e.page.goto(`/t/${arena.slug}/join?c=${arena.inviteCode}&i=${tag}&autojoin=1`, { waitUntil: "domcontentloaded" });
      await expect(card).toHaveAttribute("data-state", "default", { timeout: 60_000 });
      await expect(e.page.getByTestId("join-button")).toHaveAttribute("data-hydrated", "", { timeout: 60_000 });
      await e.page.waitForTimeout(3_000); // what an auto-join would have done by now (TOU-4a answers in < 1 s)
      await expect(card).toHaveAttribute("data-state", "default");
      expect(await participantRows(arena.slug), "an outside autojoin link wrote no participant").toEqual([]);

      // Join → joined.
      await e.page.goto(invite, { waitUntil: "domcontentloaded" });
      await expect(card).toHaveAttribute("data-state", "default", { timeout: 60_000 });
      await expect(e.page.getByTestId("join-button")).toHaveAttribute("data-hydrated", "", { timeout: 60_000 });
      await e.page.getByTestId("join-button").click();
      await expect(card).toHaveAttribute("data-state", "joined", { timeout: 30_000 });
      await expect(card).toContainText("You’re in. We will notify you five minutes before the start.");
      await telemetry.expect("tournament_joined", { via: "invite" }, { source: "server", distinctId: e.ref, count: 1, timeout: 30_000 });
      expect((await participantRows(arena.slug)).map((r) => r.email)).toEqual([letterEmail("E").toLowerCase()]);

      // A blocked inviter (P10's user_blocks, by the viewer): the join page drops the "invited by" line, also after the
      // client's TOU-12 refetch (verify-1-cycle-2 tests-quality 3). The leased admin is the viewer and blocks E, whose
      // own lobby link carries E's tag; the block is removed afterwards. The block is the admin persona's own
      // `user_blocks` row (the row P10's ME-12a writes): the shared members A-P have no handle in the local database
      // (P10 assigns one on its onboarding path), so ME-12a, which takes a handle, cannot name E (REGRESSION-3: "E has
      // a handle to block", received null). Only the leased persona's row is written; E's own row is never touched.
      const eInvite = await inviteOf(e.page, arena.slug);
      expect(new URL(eInvite, "http://x").searchParams.get("i"), "E's link carries E's own tag").not.toBe(tag);
      const eName = await displayNameOf(letterEmail("E"));
      const blockSql = (verb: "INSERT" | "DELETE") =>
        verb === "INSERT"
          ? `INSERT INTO user_blocks ("blockerId", "blockedId") SELECT a.id, b.id FROM users a, users b
              WHERE lower(a.email) = lower($1) AND lower(b.email) = lower($2) ON CONFLICT DO NOTHING`
          : `DELETE FROM user_blocks WHERE "blockerId" = (SELECT id FROM users WHERE lower(email) = lower($1))
              AND "blockedId" = (SELECT id FROM users WHERE lower(email) = lower($2))`;
      const wrote = await withE2eDb((db) => db.$executeRawUnsafe(blockSql("INSERT"), admin.email, letterEmail("E")));
      expect(wrote, "the admin persona blocks E").toBe(1);
      try {
        await page.goto(eInvite, { waitUntil: "domcontentloaded" });
        const adminCard = page.getByTestId("join-card");
        await expect(adminCard).toHaveAttribute("data-state", "default", { timeout: 60_000 });
        await expect(page.getByTestId("join-button")).toHaveAttribute("data-hydrated", "", { timeout: 60_000 });
        await page.waitForTimeout(1_500); // the client's TOU-12 refetch has answered
        await expect(adminCard).not.toContainText("You’re invited by");
        await expect(adminCard).not.toContainText(eName);
      } finally {
        await withE2eDb((db) => db.$executeRawUnsafe(blockSql("DELETE"), admin.email, letterEmail("E")));
      }

      // A bad code: the short link and the join page both show not_found.
      for (const url of ["/join-tournament/ZZZZ2222", `/t/${arena.slug}/join?c=ZZZZ2222`]) {
        await e.page.goto(url, { waitUntil: "domcontentloaded" });
        await expect(e.page.getByText("This invite doesn’t lead anywhere")).toBeVisible({ timeout: 60_000 });
      }
    },
  );

  test("full (cap 2) and closed (late entry over)", { tag: ["@state:V4TournamentJoin.full", "@state:V4TournamentJoin.closed"] }, async ({ page, leasePersona, seat }) => {
    test.setTimeout(300_000);
    await signInAdmin(page, leasePersona, "/admin");
    const full = await createArena(page, { name: `E2E Full ${Date.now().toString(36)}`, visibility: "invite", maxParticipants: 2 });
    janitor.add(full.slug);
    const fullInvite = await inviteOf(page, full.slug);
    const f = await seat("F");
    const g = await seat("G");
    for (const s of [f, g]) expect(await joinArena(s.page, full.slug, full.inviteCode)).toBe(201);
    const h = await seat("H");
    await h.page.goto(fullInvite, { waitUntil: "domcontentloaded" });
    await expect(h.page.getByTestId("join-card")).toHaveAttribute("data-state", "full", { timeout: 60_000 });
    await expect(h.page.getByTestId("join-card")).toContainText("Tournament Full. All 2 places are taken.");
    expect(await joinArena(h.page, full.slug, full.inviteCode), "the API agrees: 409 tournament_full").toBe(409);

    // Closed: started, late entry over.
    const closed = await createArena(page, { name: `E2E Closed ${Date.now().toString(36)}`, visibility: "invite", maxParticipants: 8 });
    janitor.add(closed.slug);
    const closedInvite = await inviteOf(page, closed.slug);
    for (const s of [f, g]) expect(await joinArena(s.page, closed.slug, closed.inviteCode)).toBe(201);
    await startArena(page, closed.slug);
    await shiftArena(page.request, closed.slug, { endsInSec: 25 * 60, lateJoinInSec: -60 });
    const i = await seat("I");
    await i.page.goto(closedInvite, { waitUntil: "domcontentloaded" });
    const card = i.page.getByTestId("join-card");
    await expect(card).toHaveAttribute("data-state", "closed", { timeout: 60_000 });
    await expect(card).toContainText(/Registration Closed\./);
    expect(await joinArena(i.page, closed.slug, closed.inviteCode), "the API agrees: 409 registration_closed").toBe(409);

    // Once finished, an invite-only arena's results are never indexed; a public one's are (FIX-2 S4, `results/page.tsx`
    // noIndex: !done || !listed; verify-1-cycle-2 tests-quality 3).
    const end = await page.request.post(`/api/tournaments/${closed.slug}/end`, { data: {} });
    expect(end.status(), `TOU-9b: ${await end.text()}`).toBe(200);
    await expect.poll(async () => (await tournamentRow(closed.slug))?.status, { timeout: 90_000, message: "the engine finalizes the ended arena" }).toBe("COMPLETED");
    const robotsOf = async (url: string) => {
      const res = await page.request.get(url, { timeout: 120_000 });
      expect(res.status(), url).toBe(200);
      return /<meta name="robots" content="([^"]*)"/.exec(await res.text())?.[1] ?? "";
    };
    // fix-r20 item 5: a non-production build writes the site default "noindex, nofollow" on every page (fix-r14b item 6,
    // lib/seo/site-metadata.ts, by noindexFor), so the arena's own rule (FIX-2 S4: invite-only results never indexed,
    // public ones indexable) is only observable on a production build; on any other build both carry the default.
    const siteIndexable = !noindexFor(process.env);
    const invite = await robotsOf(`/t/${closed.slug}/results`);
    const pub = await robotsOf("/t/october-kasparov-open-6tt/results");
    if (siteIndexable) {
      expect(invite, "invite-only results").toMatch(/noindex/);
      expect(pub, "a public arena's results (P12 dev seed)").not.toMatch(/noindex/);
    } else {
      expect([invite, pub], "a non-production build: the site default on both").toEqual(["noindex, nofollow", "noindex, nofollow"]);
    }
  });

  test(
    "paywalled (Q) and trial (R) return here with autojoin=1; signed out → sign in → joined",
    { tag: ["@state:V4TournamentJoin.paywalled", "@state:V4TournamentJoin.trial", "@state:V4TournamentJoin.signed_out"] },
    async ({ page, browser, leasePersona }) => {
      test.setTimeout(300_000);
      await signInAdmin(page, leasePersona, "/admin");
      const arena = await createArena(page, { name: `E2E Gate ${Date.now().toString(36)}`, visibility: "invite", startsInMin: 25 });
      janitor.add(arena.slug);
      const invite = await inviteOf(page, arena.slug);
      const baseURL = test.info().project.use.baseURL;

      for (const [letter, state, testId, label] of [
        ["Q", "paywalled", "join-renew", /^Renew and Join · \$\d+(\.\d{2})? a Month$/],
        ["R", "trial", "join-trial", /^Start \d+-Day Free Trial and Join$/],
      ] as const) {
        const ctx = await browser.newContext({ baseURL });
        try {
          const p = await ctx.newPage();
          await signIn(p, letterEmail(letter), "", { onboarding: "as-is", landing: "/tournaments" });
          await p.goto(invite, { waitUntil: "domcontentloaded" });
          await expect(p.getByTestId("join-card")).toHaveAttribute("data-state", state, { timeout: 60_000 });
          const cta = p.getByTestId(testId);
          await expect(cta).toHaveText(label);
          const href = new URL((await cta.getAttribute("href"))!, "http://x");
          const back = href.searchParams.get("redirect_url") ?? href.searchParams.get("returnTo") ?? "";
          expect(back, `${letter}: the D18 target returns to this invite with autojoin=1`).toMatch(new RegExp(`^/t/${arena.slug}/join\\?.*autojoin=1`));
          expect(await joinArena(p, arena.slug, arena.inviteCode), `${letter}: TOU-4a answers 402`).toBe(402);
        } finally {
          await ctx.close();
        }
      }

      // Signed out → Sign In to Join → the sign-in page returns here → joined (autojoin).
      const so = await browser.newContext({ baseURL });
      try {
        const sp = await so.newPage();
        await sp.goto(invite, { waitUntil: "domcontentloaded" });
        await expect(sp.getByTestId("join-card")).toHaveAttribute("data-state", "signed_out", { timeout: 60_000 });
        await expect(sp.getByTestId("join-sign-in")).toHaveText("Sign In to Join");
        // The click arms the automatic join for this tab (features/tournaments/autojoin.ts), from a listener the page has
        // once it is hydrated. Before that the link still leads to sign-in, and the way back shows "Join Tournament"
        // (CI run 53246538382: J came back and nothing joined).
        await waitHydrated(sp, '[data-testid="join-sign-in"]');
        await sp.getByTestId("join-sign-in").click();
        await expect(sp).toHaveURL(/\/sign-in/, { timeout: 60_000 });
        const landing = new URL(new URL(sp.url()).searchParams.get("redirect_url") ?? "", "http://x");
        expect(landing.pathname, "sign-in returns to the join page").toBe(`/t/${arena.slug}/join`);
        expect(landing.searchParams.get("autojoin")).toBe("1");
        await signIn(sp, letterEmail("J"), "", { landing: `${landing.pathname}${landing.search}` });
        await expect(sp).toHaveURL(new RegExp(`/t/${arena.slug}`), { timeout: 60_000 });
        await expect
          .poll(async () => (await participantRows(arena.slug)).map((r) => r.email), { timeout: 60_000, message: "J joined after signing in" })
          .toContain(letterEmail("J").toLowerCase());
      } finally {
        await so.close();
      }
    },
  );

  // fix-r16 item 1 (P12 dev tester pass 2026-12-24: without the code a member and a signed-out visitor saw an invite-only
  // arena's name, countdown, position, format and player list). The rule (features/tournaments/access.ts): an
  // invite-only arena is open to its participants, admins and holders of the code; everyone else gets the neutral
  // "invite-only" page, and the public reads answer 404 without `c`. fix-r17 F3: no page of its own either: everything
  // answers as for an unknown slug (the 404's copy mentions invite links).
  test("an invite-only arena shows nothing without its code; participants, the admin and the code see the lobby", async ({ page, browser, leasePersona, seat }) => {
    test.setTimeout(300_000);
    await signInAdmin(page, leasePersona, "/admin");
    const name = `E2E Private ${Date.now().toString(36)}`;
    const arena = await createArena(page, { name, visibility: "invite", startsInMin: 25 });
    janitor.add(arena.slug);
    const e = await seat("E");
    expect(await joinArena(e.page, arena.slug, arena.inviteCode)).toBe(201);
    const eName = await displayNameOf(letterEmail("E"));

    // fix-r17 F3: exactly what a made-up slug gets, page by page and read by read (status, page, API answer).
    const ghost = `no-such-arena-${Date.now().toString(36)}`;
    const answerOf = async (p: import("@playwright/test").Page, s: string) => {
      const out: string[] = [];
      for (const path of [`/t/${s}`, `/t/${s}/results`]) {
        const res = await p.goto(path, { waitUntil: "domcontentloaded" });
        await expect(p.getByTestId("tournament-not-found")).toBeVisible({ timeout: 60_000 });
        // The title can arrive after the page's body: read at once, it was "" now and then.
        await expect(p).toHaveTitle(/\S/, { timeout: 30_000 });
        out.push(`${path.replace(s, "<slug>")} ${res?.status()} ${await p.getByRole("heading", { level: 1 }).innerText()} | ${await p.title()}`);
      }
      for (const api of ["", "/participants", "/standings", "/results", "/me", "/results/me"]) {
        const res = await p.request.get(`/api/tournaments/${s}${api}`);
        out.push(`${api || "/"} ${res.status()} ${((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code ?? ""}`);
      }
      return out;
    };
    const expectHidden = async (p: import("@playwright/test").Page, who: string) => {
      const real = await answerOf(p, arena.slug);
      await expect(p.locator("body"), who).not.toContainText(name);
      await expect(p.locator("body"), who).not.toContainText(eName);
      expect(real, `${who}: the invite-only arena answers exactly as an unknown slug`).toEqual(await answerOf(p, ghost));
      expect(real[0], who).toMatch(/ 404 Tournament Not Found/);
    };
    // A member who was not invited, and a signed-out visitor.
    const f = await seat("F");
    await expectHidden(f.page, "member F");
    const baseURL = test.info().project.use.baseURL;
    const anon = await browser.newContext({ baseURL });
    try {
      await expectHidden(await anon.newPage(), "signed out");
    } finally {
      await anon.close();
    }
    // The code opens it (page and API); the participant and the admin see it without one.
    await f.page.goto(`/t/${arena.slug}?c=${arena.inviteCode}`, { waitUntil: "domcontentloaded" });
    await expect(f.page.getByTestId("tournament-not-found")).toHaveCount(0);
    await expect(f.page.locator("body")).toContainText(name, { timeout: 60_000 });
    expect((await f.page.request.get(`/api/tournaments/${arena.slug}?c=${arena.inviteCode}`)).status()).toBe(200);
    for (const [p, who] of [[e.page, "participant E"], [page, "admin"]] as const) {
      await p.goto(`/t/${arena.slug}`, { waitUntil: "domcontentloaded" });
      await expect(p.getByTestId("tournament-not-found"), who).toHaveCount(0);
      await expect(p.locator("body"), who).toContainText(eName, { timeout: 60_000 });
    }
  });
});

