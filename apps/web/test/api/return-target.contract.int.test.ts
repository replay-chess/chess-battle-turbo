// GET /api/return-target on a real Postgres (phase-11 plan §12.2, §8.3, D23, §5.2 "0 DB on a hit"): the seeded legend
// positions (the content seed's real game scores), legends and the 3,641 openings, read through the P11 catalogue
// adapter and Next's real Data Cache (test/helpers/next-data-cache.ts). A legend position answers its board, label and
// "Wijk aan Zee 1999 · White to move after 23…Qd6"; a cold call reads the volumes once, a warm one runs 0 statements;
// a private path runs 0 statements on a cold cache too; unknown slugs are 204.
//
// Skipped unless TEST_DATABASE_URL is set. Local Postgres only (the host is checked). Read only.
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { after, before, describe, it } from "node:test";
import { ReturnTarget } from "@repo/contracts/http/return-target";
import { installNextDataCache, type InstalledDataCache } from "../helpers/next-data-cache";
import { installTestDeps, jsonOf, noParams, request, type Recorded } from "../helpers/route-harness";
import { routeStatements } from "../helpers/query-counter";

// Phase 11 routes answer only with their switch on (lib/p11/api-gate.ts, FIX-1): on here; the off case is tested below.
process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";

const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});

const url = process.env.TEST_DATABASE_URL;
if (url) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: local Postgres only`);
  process.env.DATABASE_URL = url;
}

const KT_FEN = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";
type Get = (req: ReturnType<typeof request>, rc: ReturnType<typeof noParams>) => Promise<Response>;

describe("GET /api/return-target on Postgres (plan §12.2, D23)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let GET: Get;
  let recorded: Recorded;
  let restore: () => void;
  let cache: InstalledDataCache;
  let catalog: typeof import("@/lib/data/p11-catalog-source.server");

  const call = (path: string) => GET(request(`/api/return-target?path=${encodeURIComponent(path)}`), noParams());

  before(async () => {
    cache = installNextDataCache();
    // route()'s data-cache seam goes to Next's unstable_cache (the real Data Cache installed above).
    const { unstable_cache } = await import("next/cache");
    ({ recorded, restore } = installTestDeps({
      overrides: { dataCache: (fn, keyParts, options) => unstable_cache(fn, keyParts, options) },
    }));
    ({ GET } = (await import("@/app/api/return-target/route")) as unknown as { GET: Get });
    catalog = await import("@/lib/data/p11-catalog-source.server");
  });
  after(async () => {
    restore?.();
    cache?.uninstall();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  it("NEXT_PUBLIC_PUBLIC_V3 off: 404 not_found without a lookup", async () => {
    process.env.NEXT_PUBLIC_PUBLIC_V3 = "off";
    try {
      const res = await call("/home");
      assert.equal(res.status, 404);
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "not_found");
    } finally {
      process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";
    }
  });

  it("a private path runs 0 statements even on a cold cache, and never looks anything up", async () => {
    const res = await call("/review/cm3x9q2k10001");
    assert.equal(res.status, 200);
    assert.deepEqual((await jsonOf(res)).data, { kind: "page", verb: "review", label: "your game" });
    assert.equal(routeStatements(recorded), 0);
  });

  it("a legend position: board, label and detail from the seeded game score; warm = 0 statements", async () => {
    const practice = await catalog.listPracticePositions();
    const kt = practice.find((p) => p.fen === KT_FEN);
    assert.ok(kt, "the content seed's Kasparov–Topalov position");
    for (const path of [`/play/legend/${kt.slug}`, `/position/${kt.ref}`]) {
      const cold = await call(path);
      assert.equal(cold.status, 200, path);
      const body = (await jsonOf(cold)).data as ReturnTarget;
      assert.equal(ReturnTarget.safeParse(body).success, true);
      assert.equal(body.kind, "legend_position");
      assert.equal(body.verb, "play");
      assert.equal(body.label, "Garry Kasparov vs Veselin Topalov");
      assert.match(body.detail ?? "", /1999 · White to move after 23…Qd6$/);
      assert.equal(body.fen, KT_FEN);
      assert.equal(body.orientation, "white");
      const warm = await call(`${path}?utm_source=x`);
      assert.equal(await warm.text(), JSON.stringify({ data: body }), "the query string never changes the answer");
      assert.equal(routeStatements(recorded), 0, "0 statements on a Data Cache hit");
    }
  });

  it("legend and opening rows by slug; unknown slugs are 204", async () => {
    const cards = await catalog.getLegendCards();
    const kasparov = cards.find((c) => c.name === "Garry Kasparov");
    assert.ok(kasparov);
    assert.deepEqual((await jsonOf(await call(`/legends/${kasparov.slug}`))).data, { kind: "legend", verb: "open", label: "Garry Kasparov" });
    const [opening] = await catalog.searchOpenings("C20");
    assert.ok(opening, "the opening seed has C20");
    const o = (await jsonOf(await call(`/openings/${opening.slug}`))).data as ReturnTarget;
    assert.equal(o.kind, "opening");
    assert.equal(o.label, `${opening.eco} ${opening.name}`.slice(0, 80));
    assert.ok(o.fen);
    for (const p of ["/play/legend/nobody-vs-nobody-1900", "/legends/no-such-legend", "/openings/zz-none"]) {
      assert.equal((await call(p)).status, 204, p);
    }
  });
});
