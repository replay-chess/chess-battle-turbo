// Public player routes are cacheable (phase-10 plan §7.1 PLY-1..6, §9.2, §12.5 profile-public-cache, §13 WP1 acceptance):
// `GET /api/players/{u}` (and its rating history, games, stats and milestones) signed out and signed in answer
// byte-identical bodies with the CDN cache headers and no `Set-Cookie`; PLY-7 `GET /api/players/{u}/me` signed in is
// `private, no-store`, signed out 401.
// Data: pool user leased to `p10-profile` (its persona writer's games and milestones), Postgres rc-p10-dev-pg.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { P10, personaHandle } from "./_profile";

const test = mergeTests(authTest, leaseTest);

test.describe.configure({ mode: "serial" });

test.describe("public player routes", { tag: [P10] }, () => {
  test("byte-identical bodies signed in and out, CDN headers, no Set-Cookie; /me is private", async ({ page, leasePersona, playwright, baseURL }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-profile");
    const u = personaHandle("p10a", me.pool);
    await signIn(page, me.email, "", { landing: "/home" });
    const anon = await playwright.request.newContext({ baseURL: baseURL! });

    const paths = [
      `/api/players/${u}`,
      `/api/players/${u}/rating-history?pool=blitz`,
      `/api/players/${u}/games`,
      `/api/players/${u}/stats?pool=blitz`,
      `/api/players/${u}/milestones`,
    ];
    for (const path of paths) {
      let out = await anon.get(path);
      let inn = await page.request.get(path);
      // The public loader is held in the data cache for the CDN lifetime (lib/data/players.ts), and the persona's rows
      // are rewritten by every lease (new game times). When this lease follows an earlier one of the same pool user,
      // the first read can still be the earlier copy and the second the refreshed one (CI run 53001453692: the two
      // bodies differed only in the rating history's times, 120 s apart). Read the pair again until the cache has
      // settled; the bodies of one settled moment must be byte-identical.
      await expect(async () => {
        out = await anon.get(path);
        inn = await page.request.get(path);
        expect(out.status(), path).toBe(200);
        expect(inn.status(), path).toBe(200);
        expect(await inn.text(), path).toBe(await out.text());
      }).toPass({ timeout: 20_000, intervals: [500, 1_000, 2_000] });
      for (const r of [out, inn]) {
        const h = r.headers();
        expect(h["set-cookie"], path).toBeUndefined();
        expect(h["vercel-cdn-cache-control"] ?? h["cdn-cache-control"], path).toMatch(/s-maxage=\d+/);
        expect(h["cache-control"], path).toMatch(/public/);
        expect(h["vary"] ?? "", path).not.toMatch(/cookie/i);
      }
    }

    const mine = await page.request.get(`/api/players/${u}/me`);
    expect(mine.status()).toBe(200);
    expect(mine.headers()["cache-control"]).toBe("private, no-store");
    const anonMe = await anon.get(`/api/players/${u}/me`);
    expect(anonMe.status()).toBe(401);
    await anon.dispose();
  });
});
