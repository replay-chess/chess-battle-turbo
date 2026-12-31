// Learn redirects (phase-08 plan §12.3 `learn-redirects.spec.ts`, D8-5, D8-12, §7.5; IC §0.25, §4.1), signed out,
// with the public Learn pages on (LEARN_PUBLIC_V3=on, Playwright's testServerEnv):
//
//   /try, /try/x                    → /legends/positions            (P1's two lines, retargeted)
//   /legends/<cuid>                 → /legends/<slug>               (the [slug] page, catalogRedirect)
//   /openings/<cuid>                → /openings/<slug>              (the [slug] page, catalogRedirect)
//   /openings?eco=C                 → /openings/eco/c               (config/redirects/p08.mjs)
//   /position/<cuid>                → /legends/positions/<slug>     (app/position/[referenceId]/route.ts)
//   /position/<cuid>?type=opening   → /openings/<slug>
//   /learn                          → /legends
//
// **307** on the test build and on dev; **308** when the server is a production build (`/api/health` → env
// "production"): run this same file against a `NEXT_PUBLIC_APP_ENV=production APP_ENV=production` `next start`
// (E2E_BASE_URL=http://localhost:<port>; never the shared :3200 prod-guard server). The cuids are the real rows' refs
// (read-only query on the e2e database); the targets are then followed in the browser and must be 200 pages.
import type { PrismaClient } from "@repo/db";
import { expect, test } from "../../fixtures/telemetry";
import { e2eDatabaseUrl } from "../review/_lib/review";

type Ref = { ref: string; slug: string };
type Refs = { legend: Ref; position: Ref; opening: Ref };

/** Read-only: the refs and slugs of rows the product's pipelines wrote (seed-content, B11, B3, the openings seed). */
async function readRefs(): Promise<Refs> {
  const { PrismaClient: Client } = await import("@repo/db");
  const db: PrismaClient = new Client({ datasourceUrl: e2eDatabaseUrl() });
  try {
    const one = (rows: Ref[], what: string) => {
      expect(rows.length, what).toBe(1);
      return rows[0]!;
    };
    return {
      legend: one(
        await db.$queryRaw<Ref[]>`SELECT "referenceId" AS ref, slug FROM legends WHERE slug = 'paul-morphy' AND "isActive" AND "isVisible"`,
        "the Morphy legend",
      ),
      position: one(
        await db.$queryRaw<Ref[]>`SELECT "referenceId" AS ref, slug FROM chess_positions
          WHERE slug = 'kasparov-topalov-1999' AND "isActive" AND "verifiedAt" IS NOT NULL`,
        "the verified KT position",
      ),
      opening: one(
        await db.$queryRaw<Ref[]>`SELECT "referenceId" AS ref, slug FROM openings WHERE slug = 'italian-game' AND "isActive"`,
        "the Italian Game",
      ),
    };
  } finally {
    await db.$disconnect();
  }
}

test.describe("learn redirects (LEARN_PUBLIC_V3=on)", { tag: ["@p8", "@public"] }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  let refs: Refs;
  let status: 307 | 308;

  test.beforeAll(async ({ request }) => {
    refs = await readRefs();
    const health = (await (await request.get("/api/health")).json()) as { data: { env?: string } };
    status = health.data.env === "production" ? 308 : 307;
    // The switch must be on for this file: with it off, the legacy pages answer and none of these rules exist.
    const catalogue = await request.get("/legends/positions", { maxRedirects: 0 });
    expect(catalogue.status(), "LEARN_PUBLIC_V3=on (the positions catalogue answers)").toBe(200);
  });

  const cases = (): [string, string][] => [
    ["/try", "/legends/positions"],
    ["/try/x", "/legends/positions"],
    [`/legends/${refs.legend.ref}`, `/legends/${refs.legend.slug}`],
    [`/openings/${refs.opening.ref}`, `/openings/${refs.opening.slug}`],
    ["/openings?eco=C", "/openings/eco/c"],
    ["/openings?eco=a", "/openings/eco/a"],
    [`/position/${refs.position.ref}`, `/legends/positions/${refs.position.slug}`],
    [`/position/${refs.opening.ref}?type=opening`, `/openings/${refs.opening.slug}`],
    ["/learn", "/legends"],
  ];

  test("every old URL answers 307 (308 in production) to its slug URL", async ({ request }) => {
    test.setTimeout(240_000);
    for (const [from, to] of cases()) {
      const res = await request.get(from, { maxRedirects: 0, timeout: 120_000 });
      expect(res.status(), from).toBe(status);
      const location = new URL(res.headers().location ?? "", "http://localhost");
      expect(location.pathname, from).toBe(to);
    }
  });

  test("the redirect targets are live pages", async ({ page }) => {
    test.setTimeout(300_000);
    for (const [from, to] of cases()) {
      const res = await page.goto(from, { timeout: 120_000 });
      expect(res?.status(), from).toBe(200);
      expect(new URL(page.url()).pathname, from).toBe(to);
      // Let the page's own requests (clerk-js's first load) settle before leaving it: a navigation that cuts them makes
      // clerk-js log "Failed to fetch", which the console guard rightly refuses.
      await page.waitForLoadState("networkidle", { timeout: 60_000 });
    }
  });

  test("unknown refs and non-catalogue paths are a 404, never a redirect", async ({ request }) => {
    for (const from of ["/position/czzzzzzzzzzzzzzzzzzzzzzzzz", "/position/czzzzzzzzzzzzzzzzzzzzzzzzz?type=opening", "/position/paul-morphy", "/position/Bad_Ref"]) {
      const res = await request.get(from, { maxRedirects: 0 });
      expect(res.status(), from).toBe(404);
    }
    // A cuid names one row: an opening's ref without ?type still resolves to the opening.
    const opening = await request.get(`/position/${refs.opening.ref}`, { maxRedirects: 0 });
    expect(opening.status()).toBe(status);
    expect(new URL(opening.headers().location ?? "", "http://localhost").pathname).toBe(`/openings/${refs.opening.slug}`);
    // A full ECO code is not a family: no redirect, the catalogue answers.
    const full = await request.get("/openings?eco=C50", { maxRedirects: 0 });
    expect(full.status()).toBe(200);
  });
});
