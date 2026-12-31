/**
 * The legend seam's Phase 8 side (fix-b, 2026-12-04: the Play hub's Legend tab on P8's catalogue) against a real
 * Postgres after `prisma migrate deploy` + the seeds + the P8 catalogue pipelines (`db.sh up`: the five practice
 * positions KT, BF, AK, TS, Opera verified with `practiceOrder` 1–5; the other legend and opening positions without):
 *
 * - `catalogPractice()` / `hubPractice(true)` list exactly P8's verified practice set, by P8 slug, in `practiceOrder`,
 *   with the public card keys only (no spoiler), and say the CTA plays P8's route;
 * - `getPosition` / `getPositionForPlay` resolve a P8 slug through P8's catalogue (the verified legend move, the row id,
 *   the game meta from `metaFromDetail`), and refuse an unverified or unknown slug;
 * - a Friend challenge from a P8 slug resolves through the same seam (`challengeDeps().legend`), so the hub's Friend
 *   "A Legend Position" start keeps working with `learn-v3` on.
 *
 * Skipped unless TEST_DATABASE_URL is set. Read-only. A throwaway Docker Postgres only: never Neon, never production.
 */
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { installTestDeps } from "../../test/helpers/route-harness";
import { SPOILER_KEYS } from "./legend-play";
import { metaFromDetail } from "./legend-meta";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const CARD_KEYS = ["availableFrom", "black", "blurb", "event", "fen", "heroSide", "label", "sideToMove", "slug", "tc", "themes", "white", "year"];

/** An in-memory stand-in for Next's Data Cache (unstable_cache semantics: JSON round trip, keyed by keyParts). */
function memoryDataCache() {
  const store = new Map<string, string>();
  return <T>(fn: () => Promise<T>, keyParts: string[]) => async (): Promise<T> => {
    const key = keyParts.join("|");
    if (!store.has(key)) store.set(key, JSON.stringify(await fn()));
    return JSON.parse(store.get(key)!) as T;
  };
}

describe("legend-source on Phase 8's catalogue (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  let restore: () => void = () => undefined;
  let seam: typeof import("./legend-source");
  /** P8's verified practice set as the table holds it: slug → id, in practiceOrder. */
  let expected: { slug: string; id: bigint; legendMoveUci: string | null; heroSide: string | null }[] = [];
  let unverified = "";

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    restore = installTestDeps({ overrides: { dataCache: memoryDataCache() as never } }).restore;
    seam = await import("./legend-source");
    expected = await db.$queryRaw`
      SELECT slug, id, "legendMoveUci", "heroSide" FROM chess_positions
       WHERE "isActive" AND slug IS NOT NULL AND "verifiedAt" IS NOT NULL AND "practiceOrder" IS NOT NULL
         AND ("availableFrom" IS NULL OR "availableFrom" <= now())
       ORDER BY "practiceOrder", id`;
    assert.ok(expected.length >= 5, `P8 practice set on this database: ${expected.length} (run the catalogue pipelines)`);
    const [u] = await db.$queryRaw<{ slug: string }[]>`
      SELECT slug FROM chess_positions WHERE "isActive" AND slug IS NOT NULL AND "verifiedAt" IS NULL ORDER BY id LIMIT 1`;
    assert.ok(u, "an active, unverified position with a slug (seed:content openings)");
    unverified = u.slug;
  });

  after(async () => {
    restore();
    await db.$disconnect();
  });

  it("catalogPractice: P8's verified practice set by P8 slug, in practiceOrder, card keys only", async () => {
    const { items, nextCursor } = await seam.catalogPractice(new Date());
    assert.equal(nextCursor, null);
    assert.deepEqual(items.map((c) => c.slug), expected.map((e) => e.slug));
    assert.deepEqual(items.slice(0, 5).map((c) => c.slug), ["kasparov-topalov-1999", "byrne-fischer-1956", "anderssen-kieseritzky-1851", "topalov-shirov-1998", "opera-game"]);
    for (const c of items) {
      assert.deepEqual(Object.keys(c).sort(), CARD_KEYS, c.slug);
      for (const k of SPOILER_KEYS) assert.ok(!(k in c), `${k} in ${c.slug}`);
      assert.doesNotMatch(c.slug, /^c[a-z0-9]{20,31}$/, "a P8 slug, not a referenceId");
    }
    assert.ok(!items.some((c) => c.slug === unverified), "an unverified position is not practice");
  });

  it("hubPractice(learn-v3 on) is that list and plays P8's route", async () => {
    const hub = await seam.hubPractice(true, new Date());
    assert.equal(hub.practice, true);
    assert.deepEqual(hub.items.map((c) => c.slug), expected.map((e) => e.slug));
  });

  it("getPositionForPlay(P8 slug): P8's verified legend move, the row id, and the game meta of the detail", async () => {
    for (const e of expected) {
      const p = await seam.getPositionForPlay(e.slug);
      assert.ok(p, e.slug);
      assert.equal(p.slug, e.slug);
      assert.equal(BigInt(p.positionId), e.id);
      assert.equal(p.legendMoveUci, e.legendMoveUci);
      if (e.heroSide === "w" || e.heroSide === "b") assert.equal(p.heroSide, e.heroSide);
      const detail = await seam.getPosition(e.slug);
      assert.ok(detail);
      assert.deepEqual(p.meta, metaFromDetail(detail));
      assert.equal(p.meta.position?.legendSide, p.heroSide);
      for (const k of SPOILER_KEYS) assert.ok(!(k in detail), `${k} in the public detail of ${e.slug}`);
    }
  });

  it("an unverified, unknown or malformed slug resolves to nothing", async () => {
    for (const slug of [unverified, "no-such-position", "Bad Slug!", ""]) {
      assert.equal(await seam.getPositionForPlay(slug), null, slug);
      assert.equal(await seam.getPosition(slug), null, slug);
    }
  });

  it("a Friend challenge from a P8 slug resolves through the seam (the hub's legend start with learn-v3 on)", async () => {
    const { challengeDeps } = await import("@/lib/data/challenges");
    const start = await challengeDeps().legend("kasparov-topalov-1999");
    assert.ok(start, "the challenge's legend start");
    assert.equal(start.slug, "kasparov-topalov-1999");
    assert.equal(start.positionId, expected.find((e) => e.slug === "kasparov-topalov-1999")!.id);
    assert.equal(start.preview.sideToMove, "w");
    assert.equal(await challengeDeps().legend(unverified), null);
  });
});
