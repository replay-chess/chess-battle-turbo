/**
 * B3 (P8 part) · catalog-keys (phase-08 plan 6.4, 8.1, 8.2, 8.4).
 *
 *   - Legends: slug = slugify(name) (collisions -2, -3 in id order); eraKey from the free-text era (Romantic Era →
 *     romantic; Classical/Hypermodern → classical; Soviet → soviet; Modern/Contemporary → modern; unknown → NULL and
 *     reported).
 *   - Positions other than the curated set (B11 owns those, by FEN): slug = slugify("<white> <black> <year>"), else the
 *     title or tournament name, deduped with -2 against every slug in the table (including B11's); then
 *     verifyPosition() with the row's OWN pgn fills startPly, prefixSans, legendMove*, legendMateMove, ecoCode,
 *     openingName and verifiedAt, so ordinary positions become playable. A row whose PGN does not verify keeps its
 *     slug and is reported (it stays unverified, so it is not playable).
 *   - Openings: group active rows by exact name; the fewest plies, then the lowest ECO, then the lowest id owns
 *     slugify(name) with isMainline = true; the others get slugify(name)-<eco> (then -2) and isMainline = false.
 *
 * Predicate `slug IS NULL` (positions also `verifiedAt IS NULL` for the verification), keyset batches of 500, so a
 * second --apply changes 0 rows. Checks after an apply: every active row has a slug; mainlines = distinct names.
 *
 *   DATABASE_URL=<local> npx tsx scripts/backfill/catalog-keys.ts [--apply] [--revalidate-url=http://localhost:3805]
 */
import { Prisma, type PrismaClient } from "@repo/db";
import { verifyPosition } from "@repo/game-core/legend/verify";
import { assignLegendSlugs, assignOpeningSlugs, assignPositionSlugs, eraKeyOf } from "../../lib/catalog/slug";
import { loadOpeningIndex, PRACTICE_POSITIONS } from "./legend-practice-seed";
import {
  BATCH_SIZE,
  eachBatch,
  isEntryPoint,
  openP8Db,
  parseP8Args,
  recordP8Backfill,
  reportFailure,
  revalidateTags,
} from "./p08-common";

const CURATED_FENS: ReadonlySet<string> = new Set(PRACTICE_POSITIONS.map((p) => p.fen));
const CURATED_SLUGS: readonly string[] = PRACTICE_POSITIONS.map((p) => p.slug);

export interface CatalogKeysReport {
  legends: { slugged: number; eraKeyed: number; unknownEra: string[] };
  positions: { slugged: number; verified: number; failed: { slug: string; issues: string[] }[] };
  openings: { slugged: number; mainlines: number; variants: number };
  tags: string[];
}

export interface CatalogChecks {
  activeWithoutSlug: { legends: number; positions: number; openings: number };
  mainlines: number;
  distinctNames: number;
}

type Db = PrismaClient;

async function legends(db: Db, apply: boolean, report: CatalogKeysReport) {
  const rows = await db.legend.findMany({ select: { id: true, name: true, slug: true, era: true, eraKey: true }, orderBy: { id: "asc" } });
  const slugs = assignLegendSlugs(rows);
  for (const r of rows) {
    const slug = slugs.get(r.id);
    const eraKey = r.eraKey ?? eraKeyOf(r.era);
    if (!r.eraKey && !eraKey) report.legends.unknownEra.push(`${r.name} ("${r.era}")`);
    const data: { slug?: string; eraKey?: string } = {};
    if (slug) data.slug = slug;
    if (!r.eraKey && eraKey) data.eraKey = eraKey;
    if (slug) report.legends.slugged++;
    if (data.eraKey) report.legends.eraKeyed++;
    if (Object.keys(data).length === 0) continue;
    if (apply) await db.legend.updateMany({ where: { id: r.id, slug: r.slug }, data });
    report.tags.push("legends", `legend:${slug ?? r.slug}`);
  }
}

async function positions(db: Db, apply: boolean, report: CatalogKeysReport, now: Date) {
  const openingAt = await loadOpeningIndex(db);
  const taken = (await db.chessPosition.findMany({ where: { slug: { not: null } }, select: { slug: true } })).map((r) => r.slug!);
  const allTaken = [...taken, ...CURATED_SLUGS];
  await eachBatch(async (cursor, limit) => {
    const batch = await db.chessPosition.findMany({
      where: { id: { gt: cursor }, OR: [{ slug: null }, { verifiedAt: null, isActive: true }] },
      orderBy: { id: "asc" },
      take: limit,
      select: {
        id: true, slug: true, fen: true, pgn: true, whitePlayerName: true, blackPlayerName: true, eventDate: true,
        tournamentName: true, title: true, isActive: true, heroSide: true, practiceOrder: true, legendMoveUci: true,
      },
    });
    const ours = batch.filter((r) => !CURATED_FENS.has(r.fen));
    const slugs = assignPositionSlugs(
      ours.map((r) => ({ ...r, year: r.eventDate ? r.eventDate.getUTCFullYear() : null })),
      allTaken,
    );
    for (const s of slugs.values()) allTaken.push(s);
    for (const r of ours) {
      const slug = r.slug ?? slugs.get(r.id)!;
      const data: Prisma.ChessPositionUpdateInput = {};
      if (!r.slug) {
        data.slug = slug;
        report.positions.slugged++;
      }
      if (r.isActive && r.pgn) {
        const v = verifyPosition({ fen: r.fen, pgn: r.pgn, heroSide: (r.heroSide as "w" | "b" | null) ?? null, practice: r.practiceOrder !== null, legendMoveUci: r.legendMoveUci }, { openingAt });
        if (v.ok) {
          Object.assign(data, {
            startPly: v.computed.startPly, prefixSans: v.computed.prefixSans, legendMoveUci: v.computed.legendMoveUci,
            legendMoveSan: v.computed.legendMoveSan, legendMateMove: v.computed.legendMateMove, ecoCode: v.computed.ecoCode,
            openingName: v.computed.openingName, verifiedAt: now,
          });
          report.positions.verified++;
        } else {
          report.positions.failed.push({ slug, issues: v.issues });
        }
      } else if (r.isActive) {
        report.positions.failed.push({ slug, issues: ["No PGN to verify against"] });
      }
      if (Object.keys(data).length === 0) continue;
      if (apply) await db.chessPosition.updateMany({ where: { id: r.id, slug: r.slug }, data: data as Prisma.ChessPositionUpdateManyMutationInput });
      report.tags.push("positions", `position:${slug}`);
    }
    return { last: batch.at(-1)?.id ?? null, size: batch.length };
  }, BATCH_SIZE);
}

async function openings(db: Db, apply: boolean, report: CatalogKeysReport) {
  const rows = await db.opening.findMany({
    where: { isActive: true },
    select: { id: true, slug: true, name: true, eco: true, moveCount: true, isMainline: true },
    orderBy: { id: "asc" },
  });
  const plan = assignOpeningSlugs(rows);
  const entries = [...plan.entries()];
  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const chunk = entries.slice(i, i + BATCH_SIZE);
    for (const [, v] of chunk) {
      report.openings.slugged++;
      if (v.isMainline) report.openings.mainlines++;
      else report.openings.variants++;
    }
    if (!apply || chunk.length === 0) continue;
    const ids = chunk.map(([id]) => id);
    const slugs = chunk.map(([, v]) => v.slug);
    const mains = chunk.map(([, v]) => v.isMainline);
    await db.$executeRaw(Prisma.sql`
      UPDATE openings o SET slug = v.slug, "isMainline" = v.main, "updatedAt" = now()
        FROM unnest(${ids}::bigint[], ${slugs}::text[], ${mains}::boolean[]) AS v(id, slug, main)
       WHERE o.id = v.id AND o.slug IS NULL`);
  }
  if (entries.length > 0) report.tags.push("openings", "catalog-version");
}

export async function runCatalogKeys(db: Db, opts: { apply: boolean; now?: Date }): Promise<CatalogKeysReport> {
  const report: CatalogKeysReport = {
    legends: { slugged: 0, eraKeyed: 0, unknownEra: [] },
    positions: { slugged: 0, verified: 0, failed: [] },
    openings: { slugged: 0, mainlines: 0, variants: 0 },
    tags: [],
  };
  await legends(db, opts.apply, report);
  await positions(db, opts.apply, report, opts.now ?? new Date());
  await openings(db, opts.apply, report);
  report.tags = [...new Set(report.tags.length ? [...report.tags, "catalog-version"] : [])];
  const changed = report.legends.slugged + report.legends.eraKeyed + report.positions.slugged + report.positions.verified + report.openings.slugged;
  if (opts.apply && changed > 0) {
    await recordP8Backfill(db, "catalog_keys", {
      legendsSlugged: report.legends.slugged, legendsEraKeyed: report.legends.eraKeyed, positionsSlugged: report.positions.slugged,
      positionsVerified: report.positions.verified, positionsFailed: report.positions.failed.length, openingsSlugged: report.openings.slugged,
      openingMainlines: report.openings.mainlines,
    });
  }
  return report;
}

/** The plan's verification queries (every active row has a slug; mainlines = distinct names). */
export async function catalogChecks(db: Pick<PrismaClient, "$queryRaw">): Promise<CatalogChecks> {
  const [r] = await db.$queryRaw<{ l: bigint; p: bigint; o: bigint; m: bigint; d: bigint }[]>(Prisma.sql`
    SELECT (SELECT count(*) FROM legends WHERE "isActive" AND slug IS NULL) AS l,
           (SELECT count(*) FROM chess_positions WHERE "isActive" AND slug IS NULL) AS p,
           (SELECT count(*) FROM openings WHERE "isActive" AND slug IS NULL) AS o,
           (SELECT count(*) FROM openings WHERE "isActive" AND "isMainline") AS m,
           (SELECT count(DISTINCT name) FROM openings WHERE "isActive") AS d`);
  return {
    activeWithoutSlug: { legends: Number(r!.l), positions: Number(r!.p), openings: Number(r!.o) },
    mainlines: Number(r!.m),
    distinctNames: Number(r!.d),
  };
}

async function main() {
  const cli = parseP8Args(process.argv.slice(2));
  const log = (l: string) => console.log(l);
  const { db } = await openP8Db(log);
  try {
    log(cli.apply ? "mode     APPLY" : "mode     dry run (pass --apply to write)");
    const r = await runCatalogKeys(db, { apply: cli.apply });
    log(`legends   slugs ${r.legends.slugged}, eraKey ${r.legends.eraKeyed}${r.legends.unknownEra.length ? `; unknown era: ${r.legends.unknownEra.join(", ")}` : ""}`);
    log(`positions slugs ${r.positions.slugged}, verified ${r.positions.verified}, not verifiable ${r.positions.failed.length}`);
    // `catalog.verify_failed` (plan §10.2): the scripts run outside the app, so the message is the report line itself.
    for (const f of r.positions.failed) log(`  report  catalog.verify_failed ${f.slug}: ${f.issues.join("; ")}`);
    log(`openings  slugs ${r.openings.slugged} (mainlines ${r.openings.mainlines}, variants ${r.openings.variants})`);
    if (cli.apply) {
      const c = await catalogChecks(db);
      log(`checks    active without slug ${JSON.stringify(c.activeWithoutSlug)}; mainlines ${c.mainlines} = distinct names ${c.distinctNames}`);
      if (c.activeWithoutSlug.legends + c.activeWithoutSlug.openings > 0 || c.mainlines !== c.distinctNames) process.exitCode = 1;
      for (const line of await revalidateTags(cli.options.get("revalidate-url"), r.tags)) log(line);
    }
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) main().catch((err) => reportFailure("catalog-keys", err));
