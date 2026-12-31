/**
 * The Phase 8 content pipelines on a real Postgres after `prisma migrate deploy` and the product's catalogue seeds
 * (seed.ts, opening-seed.ts, seed-content.ts, P3's opening-epd backfill): B11 legend-practice-seed, B3 catalog-keys,
 * J8 openings/enrich and J7 lessons/build each run `--apply` twice and the second run changes 0 rows; B11 leaves 5
 * verified practice positions and the 2 without a trusted score inactive; B3 leaves every active row with a slug and
 * one mainline per opening name; the Opera Game builds unpublished with its 15 steps. B4 (explanations) and B12
 * (portraits) run against a temporary directory store inside a transaction that is rolled back, so the shared catalogue
 * is not changed: B4 on the opera-game position and the Italian Game opening carrying the repo's explanation fixture
 * (the shape P3's A9 serves), checked by SHA-256; B12 on Paul Morphy with a local image (the Wikimedia download is the
 * only fake). The global Prisma omit hides the explanation columns unless a query selects them.
 * Skipped unless TEST_DATABASE_URL is a local Postgres (never Neon).
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, describe, it } from "node:test";
import { createPrismaClient, Prisma, type PrismaClient } from "@repo/db";
import { legendCompareFixture } from "@repo/contracts/http/fixtures/review";
import { catalogChecks, runCatalogKeys } from "./catalog-keys";
import { moveExplanations, verifyExplanations } from "./explanations-to-r2";
import { portraitChecks, runPortraits } from "./legend-portraits";
import { runPracticeSeed } from "./legend-practice-seed";
import { dirStore } from "./r2-store";
import { runEnrich } from "../openings/enrich";
import { buildLesson, readLessonFiles, writeLesson } from "../lessons/build";
import { withCatalogLock } from "../../test/helpers/catalog-lock";

const url = process.env.TEST_DATABASE_URL;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "postgres"]);
const ROLLBACK = "rollback (test isolation)";

describe("Phase 8 content pipelines (Postgres)", { skip: url && LOCAL.has(new URL(url).hostname) ? false : "TEST_DATABASE_URL (local) not set" }, () => {
  let prisma: PrismaClient;
  let dir: string;

  before(async () => {
    prisma = createPrismaClient({ datasourceUrl: url! });
    dir = await mkdtemp(path.join(tmpdir(), "p8-media-"));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
    await prisma?.$disconnect();
  });

  /** Runs `fn` in a transaction and rolls it back. */
  async function rolledBack(fn: (tx: PrismaClient) => Promise<void>) {
    await assert.rejects(
      prisma.$transaction(async (tx) => {
        await fn(tx as unknown as PrismaClient);
        throw new Error(ROLLBACK);
      }, { timeout: 60_000 }),
      new RegExp(ROLLBACK.replace(/[()]/g, "\\$&")),
    );
  }

  it("B11: 5 verified practice positions, 2 inactive; a second apply changes nothing", () => withCatalogLock(prisma, async () => {
      await runPracticeSeed(prisma, { apply: true });
      const r = await runPracticeSeed(prisma, { apply: true });
      assert.deepEqual(r.counts, { insert: 0, update: 0, unchanged: 7, conflict: 0, verified: 5, inactive: 2 });
      const rows = await prisma.chessPosition.findMany({
        where: { slug: { in: r.rows.map((x) => x.slug) } },
        select: { slug: true, isActive: true, practiceOrder: true, verifiedAt: true, legendMoveUci: true, legendMateMove: true, prefixSans: true },
        orderBy: [{ practiceOrder: { sort: "asc", nulls: "last" } }, { slug: "asc" }],
      });
      assert.deepEqual(rows.map((x) => [x.slug, x.isActive, x.practiceOrder, x.legendMoveUci, !!x.verifiedAt]), [
        ["kasparov-topalov-1999", true, 1, "d1d4", true], ["byrne-fischer-1956", true, 2, "g4e6", true],
        ["anderssen-kieseritzky-1851", true, 3, "f4d6", true], ["topalov-shirov-1998", true, 4, "f5h3", true],
        ["opera-game", true, 5, "c3b5", true], ["morphy-anderssen-1858-game-9", false, null, null, false],
        ["paulsen-morphy-1857", false, null, null, false],
      ]);
      assert.equal(rows.find((x) => x.slug === "opera-game")!.legendMateMove, 17);
      assert.equal(rows.find((x) => x.slug === "kasparov-topalov-1999")!.prefixSans!.split(" ").length, 46);
  }));

  it("B3: every active row has a slug, mainlines = distinct names; a second apply changes nothing", async () => {
    await runCatalogKeys(prisma, { apply: true });
    // CI's shared database: other phases' suites insert legends, positions and openings (no slug yet) while this one
    // runs, so "a second apply changes nothing" is checked with the three tables held still inside a transaction that is
    // rolled back (their inserts wait; the first apply in it picks up whatever arrived since the one above).
    await rolledBack(async (tx) => {
      await tx.$executeRaw(Prisma.sql`LOCK TABLE legends, chess_positions, openings IN SHARE ROW EXCLUSIVE MODE`);
      await runCatalogKeys(tx, { apply: true });
      const r = await runCatalogKeys(tx, { apply: true });
      assert.deepEqual([r.legends.slugged, r.legends.eraKeyed, r.positions.slugged, r.positions.verified, r.openings.slugged], [0, 0, 0, 0, 0]);
      const c = await catalogChecks(tx);
      assert.deepEqual(c.activeWithoutSlug, { legends: 0, positions: 0, openings: 0 });
      assert.equal(c.mainlines, c.distinctNames);
    });
    const morphy = await prisma.legend.findFirst({ where: { name: "Paul Morphy" }, select: { slug: true, eraKey: true } });
    assert.deepEqual(morphy, { slug: "paul-morphy", eraKey: "romantic" });
    const italian = await prisma.opening.findUnique({ where: { slug: "italian-game" }, select: { isMainline: true, pgn: true } });
    assert.deepEqual(italian, { isMainline: true, pgn: "1. e4 e5 2. Nf3 Nc6 3. Bc4" });
  });

  it("J8 enrich: the Italian drill line and its 10 notes; a second apply is unchanged", async () => {
    await runEnrich(prisma, { apply: true });
    const r = await runEnrich(prisma, { apply: true });
    assert.deepEqual(r.counts, { files: 1, update: 0, unchanged: 1, invalid: 0 });
    const row = await prisma.opening.findUnique({ where: { slug: "italian-game" }, select: { drillLine: true, moveNotes: true } });
    assert.equal(row!.drillLine, "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d4 e5d4");
    assert.equal((row!.moveNotes as { notes: string[] }).notes.length, 10);
  });

  it("J7: --apply alone never publishes (or unpublishes) the Opera Game; an unchanged rebuild keeps its contentVersion", async () => {
    const opera = readLessonFiles().find((f) => f.file === "morphy-opera-game.json")!;
    const built = buildLesson(opera.raw, opera.pgn);
    assert.deepEqual(built.issues, []);
    await writeLesson(prisma, built, { apply: true });
    const before = await prisma.lesson.findUnique({ where: { slug: "morphy-opera-game" }, select: { contentVersion: true } });
    const again = await writeLesson(prisma, buildLesson(opera.raw, opera.pgn), { apply: true });
    assert.deepEqual([again.action, again.contentVersion], ["unchanged", before!.contentVersion]);
    const row = await prisma.lesson.findUnique({
      where: { slug: "morphy-opera-game" },
      select: { isPublished: true, legendOrder: true, pathOrder: true, playItOutPly: true, legend: { select: { slug: true } }, chessPosition: { select: { slug: true } }, steps: { orderBy: { ply: "asc" }, select: { ply: true, checkpoint: true, badge: true } } },
    });
    assert.deepEqual([row!.legendOrder, row!.pathOrder, row!.playItOutPly, row!.legend.slug, row!.chessPosition!.slug], [2, 1, 18, "paul-morphy", "opera-game"]);
    assert.equal(row!.steps.length, 15);
    assert.deepEqual(row!.steps.filter((s) => s.checkpoint).map((s) => [s.ply, s.badge]), [[25, "best"], [31, "brilliant"], [33, "best"]]);
    // Publication (in rolled-back transactions: CI's seed publishes this lesson with --reviewed-by=ci-fixture and the
    // lessons suite runs on the same database, so the shared row is never asserted on outside a transaction that holds it).
    await rolledBack(async (tx) => {
      // From the state a first J7 build leaves (unverified, unpublished): --apply keeps it so, and --publish without
      // --reviewed-by cannot publish it; --reviewed-by + --publish does.
      await tx.$executeRaw(Prisma.sql`UPDATE lessons SET "isPublished" = false, "verifiedAt" = NULL WHERE slug = 'morphy-opera-game'`);
      const plain = await writeLesson(tx, buildLesson(opera.raw, opera.pgn), { apply: true });
      assert.deepEqual([plain.action, plain.verified, plain.published], ["unchanged", false, false]);
      const unreviewed = await writeLesson(tx, buildLesson(opera.raw, opera.pgn), { apply: true, publish: true });
      assert.deepEqual([unreviewed.action, unreviewed.verified, unreviewed.published], ["unchanged", false, false]);
      const reviewed = await writeLesson(tx, buildLesson(opera.raw, opera.pgn), { apply: true, reviewedBy: "int-test", publish: true });
      assert.deepEqual([reviewed.action, reviewed.verified, reviewed.published], ["update", true, true]);
      // A published, verified lesson stays published through an unchanged --apply rebuild.
      const kept = await writeLesson(tx, buildLesson(opera.raw, opera.pgn), { apply: true });
      assert.deepEqual([kept.action, kept.verified, kept.published], ["unchanged", true, true]);
      const stored = await tx.lesson.findUnique({ where: { slug: "morphy-opera-game" }, select: { isPublished: true, verifiedAt: true } });
      assert.equal(stored!.isPublished, true);
      assert.ok(stored!.verifiedAt);
    });
    // A changed lesson without --reviewed-by is a new content version (in a rolled-back transaction).
    await rolledBack(async (tx) => {
      const edited = JSON.parse(JSON.stringify(opera.raw)) as { narration: Record<string, string> };
      edited.narration["19"] = "Morphy gives a knight for two pawns to open lines.";
      const r = await writeLesson(tx, buildLesson(edited, opera.pgn), { apply: true });
      assert.deepEqual([r.action, r.changed, r.contentVersion], ["update", ["steps"], before!.contentVersion + 1]);
      // ... and loses its sign-off: unverified and unpublished until it is reviewed again.
      assert.deepEqual([r.verified, r.published], [false, false]);
    });
  });

  it("B4: explanations move to the store, SHA-256 verified, flags set; a second run moves nothing (rolled back)", async () => {
    const explanation = legendCompareFixture({ status: "ready", withExplanation: true }).explanation;
    assert.ok(explanation);
    const store = dirStore(path.join(dir, "b4"), "https://media.example");
    await rolledBack(async (tx) => {
      await tx.$executeRaw(Prisma.sql`UPDATE chess_positions SET explanation = ${JSON.stringify(explanation)}::jsonb WHERE slug = 'opera-game'`);
      await tx.$executeRaw(Prisma.sql`UPDATE openings SET explanation = ${JSON.stringify(explanation)}::jsonb WHERE slug = 'italian-game'`);
      const first = await moveExplanations(tx, store, { apply: true });
      assert.deepEqual(first.moved, { chess_positions: 1, openings: 1 });
      assert.deepEqual(first.mismatches, []);
      const v = await verifyExplanations(tx, store);
      assert.equal(v.ok, true);
      assert.equal(v.checked, 2);
      const second = await moveExplanations(tx, store, { apply: true });
      assert.deepEqual([second.candidates, second.moved], [{ chess_positions: 0, openings: 0 }, { chess_positions: 0, openings: 0 }]);
      const [row] = await tx.$queryRaw<{ url: string; has: boolean }[]>(Prisma.sql`SELECT "explanationUrl" AS url, "hasExplanation" AS has FROM chess_positions WHERE slug = 'opera-game'`);
      assert.match(row!.url, /^https:\/\/media\.example\/explanations\/position\/c[a-z0-9]+\.v1\.json$/);
      assert.equal(row!.has, true);
      // Tampering with the object fails the check.
      const key = row!.url.replace("https://media.example/", "");
      await writeFile(path.join(dir, "b4", key), "{}");
      assert.equal((await verifyExplanations(tx, store)).ok, false);
    });
  });

  it("B12: an allowed portrait becomes two WebP renditions on the media host; a second run is unchanged (rolled back)", async () => {
    const sharp = (await import("sharp")).default;
    const img = path.join(dir, "morphy.jpg");
    await writeFile(img, await sharp({ create: { width: 320, height: 420, channels: 3, background: { r: 90, g: 80, b: 70 } } }).jpeg().toBuffer());
    const store = dirStore(path.join(dir, "b12"), "https://media.example");
    const entries = [{ slug: "paul-morphy", sourceUrl: "https://commons.wikimedia.org/wiki/File:Paul_Morphy.jpg", fileUrl: pathToFileURL(img).href, licence: "PD", credit: "Public domain (test image)" }];
    await rolledBack(async (tx) => {
      const first = await runPortraits(tx, store, entries, { apply: true, mediaBase: "https://media.example" });
      assert.deepEqual(first.set, ["paul-morphy"]);
      const second = await runPortraits(tx, store, entries, { apply: true, mediaBase: "https://media.example" });
      assert.deepEqual(second.set, []);
      assert.deepEqual(await portraitChecks(tx, "https://media.example"), []);
      const m = await tx.legend.findUnique({ where: { slug: "paul-morphy" }, select: { profilePhotoUrl: true, portraitLicence: true } });
      assert.match(m!.profilePhotoUrl!, /^https:\/\/media\.example\/legends\/paul-morphy\/portrait-[0-9a-f]{8}-256\.webp$/);
      assert.ok(await store.head(m!.profilePhotoUrl!.replace("https://media.example/", "").replace("-256.", "-96.")));
      const cleared = await runPortraits(tx, store, [], { apply: true, mediaBase: "https://media.example" });
      assert.deepEqual(cleared.cleared, ["paul-morphy (no portrait entry)"]);
    });
  });

  it("the global omit hides chess_positions.explanation and openings.explanation unless selected", async () => {
    const p = await prisma.chessPosition.findFirst({ where: { slug: "opera-game" } });
    assert.equal("explanation" in p!, false);
    assert.equal("explanationUrl" in p!, true);
    const o = await prisma.opening.findFirst({ where: { slug: "italian-game" } });
    assert.equal("explanation" in o!, false);
    const s = await prisma.opening.findFirst({ where: { slug: "italian-game" }, select: { explanation: true } });
    assert.equal("explanation" in s!, true);
  });
});
