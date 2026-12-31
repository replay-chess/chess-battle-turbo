// The owner test script, signed out and as user R (phase-08 plan §1.2 steps 1–4 and "As user R"), walked in the
// owner's order on a desktop and a phone, with a screenshot per step (see _lib/owner-script.ts). Data: the catalogue
// rows the product's pipelines wrote (seed-content, B11 positions, B3 slugs, the openings seed, J7's published Opera
// lesson) on the stack's database. The Vercel edge (`x-vercel-cache`) and Neon's query log are not local: on a
// production build the local equivalent is Next's own cache (`x-nextjs-cache: HIT` on the second request: the page was
// not rendered again, so no query ran).
import { mergeTests } from "@playwright/test";
import type { PrismaClient } from "@repo/db";
import { test as authTest } from "../../fixtures/auth";
import { expect, test as telemetryTest } from "../../fixtures/telemetry";
import { e2eDatabaseUrl } from "../review/_lib/review";
import { DEVICES, type DeviceName } from "../review/_lib/devices";
import { drillMove, ITALIAN_USER_MOVES, positionsCta, shot, visible } from "./_lib/owner-script";
import { SIGN_UP_PATH_RE } from "../../fixtures/p11-build";

const test = mergeTests(authTest, telemetryTest);
test.describe.configure({ mode: "serial" });

/**
 * Step 1's pages. The two board pages of the positions catalogue (S1, S2) are drawn without the Learn sub-nav
 * (`ViewportStage` → `MarketingTopNav` → `BoardStage`, plan §4 S1/S2 and the V3TryCatalogue board), so §1.2's "and the
 * Learn sub-nav" holds for the other seven.
 */
const BOARD_PAGES = new Set(["/legends/positions", "/legends/positions/kasparov-topalov-1999"]);
/** The position detail page's phone layout: `position-phone-bar` instead of the marketing header (S2, tab-bar mode). */
const PHONE_BAR_PAGE = "/legends/positions/kasparov-topalov-1999";
const PUBLIC_PAGES = [
  "/legends",
  "/legends/paul-morphy",
  "/legends/positions",
  "/legends/positions/kasparov-topalov-1999",
  "/openings",
  "/openings/eco/c",
  "/openings/italian-game",
  "/learn/legends",
  "/learn/openings",
];
/**
 * A mainline outside the 300 prerendered ones (D8-17; popularity rank 580): rendered on its first request, then cached.
 * §1.2 writes it `kings-gambit-accepted-bishops-gambit`; §8.1's `slugify` turns every apostrophe into `-`.
 */
const COLD_OPENING = "/openings/king-s-gambit-accepted-bishop-s-gambit";
const WEB_BUILD = process.env.E2E_WEB_BUILD === "1";
const TRIAL = /^Start (Your )?7-day Free Trial/;

type Ref = { ref: string; slug: string };

/** Read-only: the old cuids of rows the pipelines wrote (the redirect sources of step 2). */
async function oldRefs(): Promise<{ legend: Ref; position: Ref; opening: Ref }> {
  const { PrismaClient: Client } = await import("@repo/db");
  const db: PrismaClient = new Client({ datasourceUrl: e2eDatabaseUrl() });
  try {
    const [legend] = await db.$queryRaw<Ref[]>`SELECT "referenceId" AS ref, slug FROM legends WHERE slug = 'paul-morphy'`;
    const [position] = await db.$queryRaw<Ref[]>`SELECT "referenceId" AS ref, slug FROM chess_positions WHERE slug = 'kasparov-topalov-1999'`;
    const [opening] = await db.$queryRaw<Ref[]>`SELECT "referenceId" AS ref, slug FROM openings WHERE slug = 'italian-game'`;
    if (!legend || !position || !opening) throw new Error("the catalogue rows of step 2 are missing (run the P8 pipelines)");
    return { legend, position, opening };
  } finally {
    await db.$disconnect();
  }
}

for (const device of ["desktop-1440", "android"] as DeviceName[]) {
  test.describe(`owner script, signed out and user R (${device})`, { tag: ["@p8", "@owner-script", "@local-only"] }, () => {
    test.use({ ...DEVICES[device] });

    test("steps 1–4 signed out", async ({ page, request }, testInfo) => {
      test.setTimeout(600_000);

      await test.step("1. the public pages: marketing header, Learn sub-nav, a cached second request", async () => {
        for (const url of PUBLIC_PAGES) {
          const res = await page.goto(url, { timeout: 120_000 });
          expect(res?.status(), url).toBe(200);
          if (device !== "desktop-1440" && url === PHONE_BAR_PAGE) {
            // S2 on phones (tab-bar mode): a back bar to the catalogue replaces the marketing header.
            await expect(page.getByTestId("position-phone-bar"), `${url}: the phone back bar`).toBeVisible();
            await expect(page.getByTestId("mkt-nav"), `${url}: marketing header (hidden on phones)`).toBeHidden();
          } else {
            await expect(page.getByTestId("mkt-nav"), `${url}: marketing header`).toBeVisible();
          }
          await expect(page.getByTestId("learn-subnav"), `${url}: Learn sub-nav`).toHaveCount(BOARD_PAGES.has(url) ? 0 : 1);
          await expect(page.getByTestId("shell-search-button"), `${url}: no member shell`).toHaveCount(0);
          await page.waitForLoadState("networkidle", { timeout: 60_000 });
          await shot(page, testInfo, device, `r01-${url.slice(1).replaceAll("/", "_")}`);
        }
        for (const url of [...PUBLIC_PAGES, COLD_OPENING]) {
          await request.get(url, { timeout: 120_000 });
          const again = await request.get(url, { timeout: 120_000 });
          expect(again.status(), url).toBe(200);
          const cache = again.headers()["x-nextjs-cache"] ?? "";
          testInfo.annotations.push({ type: "cache", description: `${url}: x-nextjs-cache=${cache || "-"} cache-control=${again.headers()["cache-control"]}` });
          if (WEB_BUILD && url !== COLD_OPENING) expect(cache, `${url}: the second request is served from Next's cache (no render, no query)`).toBe("HIT");
        }
        // An on-demand page that an earlier `next start` of the same build generated is STALE on this process's first
        // reads (self-hosted Next knows no revalidate time for a path outside the prerender manifest until it has
        // regenerated it once); once warm it is a HIT. Vercel's edge cache keeps it instead (§9.6, checked in stage B).
        if (WEB_BUILD) {
          await expect
            .poll(async () => (await request.get(COLD_OPENING, { timeout: 120_000 })).headers()["x-nextjs-cache"], { timeout: 30_000, message: `${COLD_OPENING}: warm` })
            .toBe("HIT");
        }
      });

      await test.step("2. the old URLs redirect (307 off production)", async () => {
        const refs = await oldRefs();
        const health = (await (await request.get("/api/health")).json()) as { data: { env?: string } };
        const status = health.data.env === "production" ? 308 : 307;
        const cases: [string, string][] = [
          ["/try", "/legends/positions"],
          ["/try/anything", "/legends/positions"],
          [`/legends/${refs.legend.ref}`, "/legends/paul-morphy"],
          [`/openings/${refs.opening.ref}`, `/openings/${refs.opening.slug}`],
          ["/openings?eco=C", "/openings/eco/c"],
          [`/position/${refs.position.ref}`, `/legends/positions/${refs.position.slug}`],
        ];
        for (const [from, to] of cases) {
          const res = await request.get(from, { maxRedirects: 0, timeout: 120_000 });
          expect(res.status(), from).toBe(status);
          expect(new URL(res.headers().location ?? "", "http://localhost").pathname, from).toBe(to);
        }
        await page.goto(`/legends/${refs.legend.ref}`);
        await expect(page).toHaveURL(/\/legends\/paul-morphy$/);
        await shot(page, testInfo, device, "r02-old-legend-cuid-landed");
      });

      await test.step("3. every Play button is the trial CTA to sign-up, back to /play/legend/<slug>", async () => {
        for (const url of ["/legends/positions", "/legends/positions/kasparov-topalov-1999", "/legends/paul-morphy", "/legends/garry-kasparov"]) {
          await page.goto(url, { timeout: 120_000 });
          const ctas = page.locator("[data-visitor]").filter({ visible: true });
          await expect(ctas.first(), `${url}: a CTA`).toBeVisible();
          await page.waitForLoadState("networkidle", { timeout: 60_000 });
          const n = await ctas.count();
          let plays = 0;
          for (let i = 0; i < n; i++) {
            const cta = ctas.nth(i);
            await expect(cta, `${url} CTA ${i}`).toHaveAttribute("data-visitor", "out");
            await expect(cta.locator('[data-cta-label="out"]'), `${url} CTA ${i}`).toHaveText(TRIAL);
            const href = (await cta.getAttribute("href")) ?? "";
            expect(href, `${url} CTA ${i}`).toMatch(new RegExp(`^${SIGN_UP_PATH_RE}\\?redirect_url=`));
            const back = new URL(href, "http://localhost").searchParams.get("redirect_url") ?? "";
            if (/^\/play\/legend\/[a-z0-9-]+\?entry=/.test(back)) plays++;
          }
          expect(plays, `${url}: Play buttons back to /play/legend/<slug>`).toBeGreaterThan(0);
          await shot(page, testInfo, device, `r03-${url.slice(1).replaceAll("/", "_")}`);
        }
        // D8-18: a living legend is never "Play as Kasparov"; the member label is "Play This Position".
        await page.goto("/legends/garry-kasparov");
        await expect(page.getByText(/Play as Kasparov/)).toHaveCount(0);
        await expect(page.getByTestId("legend-hero").locator('[data-cta-label="member"]').first()).toHaveText("Play This Position");
        // The sign-up page (sign-in on a build without /sign-up) keeps the way back (the click the owner makes).
        await visible(page, "legend-hero").locator("[data-visitor]").first().click();
        await page.waitForURL(new RegExp(`${SIGN_UP_PATH_RE}\\?redirect_url=%2Fplay%2Flegend%2F`), { timeout: 60_000 });
        await shot(page, testInfo, device, "r03-sign-up-from-kasparov");
      });

      await test.step("4. the Italian drill on /learn/openings, signed out, one wrong move, then the trial line", async () => {
        await page.goto("/learn/openings");
        const drill = page.getByTestId("line-drill");
        await expect(drill).toHaveAttribute("data-ready", "", { timeout: 60_000 });
        await drillMove(page, "e2", "e4");
        await expect(page.getByTestId("drill-step")).toHaveText("Move 2 of 10", { timeout: 10_000 });
        await drillMove(page, "b1", "c3");
        await expect(drill).toHaveAttribute("data-state", "wrong");
        await shot(page, testInfo, device, "r04-wrong-move");
        await expect(drill).toHaveAttribute("data-state", "drilling", { timeout: 3_000 });
        for (let i = 1; i < ITALIAN_USER_MOVES.length; i++) {
          await expect(page.getByTestId("drill-step")).toHaveText(`Move ${i * 2} of 10`, { timeout: 10_000 });
          await drillMove(page, ...ITALIAN_USER_MOVES[i]!);
        }
        await expect(drill).toHaveAttribute("data-state", "complete_out", { timeout: 10_000 });
        await expect(page.getByTestId("drill-complete")).toContainText("Start your free trial to get this line back tomorrow.");
        await shot(page, testInfo, device, "r04-complete-trial");
      });
    });

    test("as user R: Play and lessons go to pricing; the drill completes with the trial CTA", async ({ nonMemberPage: page }, testInfo) => {
      test.setTimeout(300_000);
      await test.step("R: the catalogue's Play → /pricing?reason=required&redirect_url=/play/legend/…", async () => {
        await page.goto("/legends/positions");
        const cta = positionsCta(page);
        await expect(cta).toHaveAttribute("data-visitor", "none", { timeout: 30_000 });
        const href = (await cta.getAttribute("href")) ?? "";
        expect(href).toMatch(/^\/pricing\?reason=required&redirect_url=%2Fplay%2Flegend%2F/);
        await cta.click();
        await page.waitForURL(/\/pricing\?reason=required/, { timeout: 60_000 });
        await shot(page, testInfo, device, "rR-play-to-pricing");
      });
      await test.step("R: a lesson → /pricing", async () => {
        await page.goto("/learn/lessons/morphy-opera-game?from=legend", { timeout: 120_000 });
        await page.waitForURL(/\/pricing\?reason=[a-z_]+&redirect_url=%2Flearn%2Flessons%2Fmorphy-opera-game/, { timeout: 60_000 });
        await shot(page, testInfo, device, "rR-lesson-to-pricing");
      });
      await test.step("R: the drill completes and shows the trial CTA instead of saving", async () => {
        await page.goto("/learn/openings/drill/italian-game");
        const drill = page.getByTestId("line-drill");
        await expect(drill).toHaveAttribute("data-ready", "", { timeout: 60_000 });
        for (let i = 0; i < ITALIAN_USER_MOVES.length; i++) {
          await expect(page.getByTestId("drill-step")).toHaveText(`Move ${i * 2} of 10`, { timeout: 10_000 });
          await drillMove(page, ...ITALIAN_USER_MOVES[i]!);
        }
        await expect(drill).toHaveAttribute("data-state", "complete_none", { timeout: 10_000 });
        await expect(visible(page, "drill-cta")).toHaveAttribute("href", `/pricing?reason=required&redirect_url=${encodeURIComponent("/learn/openings/drill/italian-game")}`);
        await expect(page.getByText(/In your review queue/)).toHaveCount(0);
        await shot(page, testInfo, device, "rR-drill-trial-cta");
      });
    });
  });
}
