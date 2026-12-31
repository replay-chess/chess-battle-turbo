// `tournaments-v3` off = today's tournament pages (phase-12 plan §7.10, line "tournaments-v3 switches /tournaments,
// /t/*, the redirects and the game-screen variant"; interface check D-A; verify-2 tests-quality 5). Runs only in the
// `flags-off` project (its own server with FLAGS_OVERRIDE …,tournaments-v3:off; playwright.config.ts FLAGS_OFF_SPECS
// matches every `flags-off.spec.ts`; the main projects leave it out):
//   - a member gets today's `/tournaments` (the legacy list, no v3 screen), today's `/tournament/<ref>` and
//     `/join-tournament/<ref>` pages for a real arena of the P12 dev seed (read in place, no redirect to /t/<slug>);
//   - `/t/<slug>`, its join page and its results answer 404;
//   - every v3 API answers 404 for the member, the public reads 404 signed out, the invite preview 404 for a REAL code
//     (so the 404 is the flag, not an unknown code), and nothing is written by a join attempt;
//   - the legacy list API still answers.
// Data: rc-p12 `replay` with the P12 dev seed (`friday-opera-arena-txc`, `invite-only-duel-7cm`,
// `october-kasparov-open-6tt`), read through the e2e database helper.
import { expect, test } from "../../fixtures";
import { withE2eDb } from "../../fixtures/db";

type Row = { ref: string; slug: string; code: string | null; players: number };

async function seedRow(slug: string): Promise<Row> {
  const rows = await withE2eDb((db) =>
    db.$queryRawUnsafe<Row[]>(
      `SELECT "referenceId" AS ref, slug, "inviteCode" AS code, "participantCount" AS players FROM tournaments WHERE slug = $1`,
      slug,
    ),
  );
  expect(rows, `the P12 dev seed has ${slug} (refresh the P12 dev seed)`).toHaveLength(1);
  return rows[0]!;
}

test.describe("tournaments-v3 off", () => {
  test("a member gets today's tournament pages; /t/* and the v3 APIs are 404 and write nothing", async ({ authedPage: page }) => {
    test.setTimeout(300_000);
    const live = await seedRow("friday-opera-arena-txc");
    const invite = await seedRow("invite-only-duel-7cm");
    const done = await seedRow("october-kasparov-open-6tt");
    expect(invite.code, "the invite-only arena has its code").not.toBeNull();

    // Today's list page: the legacy heading, no v3 screen.
    const list = await page.goto("/tournaments", { waitUntil: "domcontentloaded", timeout: 120_000 });
    expect(list?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "Tournaments" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Join or spectate live tournaments")).toBeVisible();
    await expect(page.getByTestId("tournaments-screen")).toHaveCount(0);

    // Today's detail and join pages, served in place for a slugged arena (no redirect to the v3 routes).
    for (const url of [`/tournament/${live.ref}`, `/join-tournament/${live.ref}`]) {
      const res = await page.request.get(url, { maxRedirects: 0, timeout: 120_000 });
      expect(res.status(), `${url} is served in place`).toBe(200);
    }
    // The legacy page reads its tournament from the legacy API on the client. On a cold `next dev` that route compiles
    // on the first request (12 s here), and an aborted first request leaves the page on "Failed to load tournament"
    // (today's behaviour, no retry). Compile it first, and prove it answers, before the page assertion.
    const legacyApi = await page.request.get(`/api/tournament/${live.ref}`, { timeout: 120_000 });
    expect(legacyApi.status(), "the legacy tournament API answers with the flag off").toBe(200);
    await page.goto(`/tournament/${live.ref}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await expect(page.getByTestId("tournament-status")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("arena-screen")).toHaveCount(0);

    // The v3 pages are not served.
    for (const url of [`/t/${live.slug}`, `/t/${live.slug}/join`, `/t/${done.slug}/results`]) {
      const res = await page.request.get(url, { maxRedirects: 0, failOnStatusCode: false, timeout: 120_000 });
      expect(res.status(), `${url} is not served`).toBe(404);
    }

    // The v3 APIs: 404 for the member, including a join attempt that would otherwise succeed, which writes nothing.
    const before = (await seedRow("friday-opera-arena-txc")).players;
    for (const url of [
      "/api/tournaments?tab=live",
      `/api/tournaments/${live.slug}`,
      `/api/tournaments/${live.slug}/standings`,
      `/api/tournaments/${live.slug}/participants`,
      `/api/tournaments/${done.slug}/results`,
      `/api/tournament-invites/${invite.code}`,
      "/api/me/tournaments",
    ]) {
      const res = await page.request.get(url, { failOnStatusCode: false, timeout: 120_000 });
      expect(res.status(), `${url} with tournaments-v3 off`).toBe(404);
    }
    const join = await page.request.post(`/api/tournaments/${live.slug}/participants`, { data: {}, failOnStatusCode: false, timeout: 120_000 });
    expect(join.status(), "TOU-4a with the flag off").toBe(404);
    expect((await seedRow("friday-opera-arena-txc")).players, "nothing written").toBe(before);

    // Signed out, the public reads are 404 too.
    const anon = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
    try {
      for (const url of [`/api/tournaments/${live.slug}`, `/api/tournament-invites/${invite.code}`, `/api/tournaments/${done.slug}/results`]) {
        const res = await anon.request.get(url, { failOnStatusCode: false, timeout: 120_000 });
        expect(res.status(), `${url} signed out`).toBe(404);
      }
    } finally {
      await anon.close();
    }

    // The legacy list API still answers (the legacy pages read it).
    const legacy = await page.request.get("/api/tournament?status=ACTIVE", { timeout: 120_000 });
    expect(legacy.status()).toBe(200);
  });
});
