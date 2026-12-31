/**
 * B11 · legend-practice-seed (phase-08 plan 6.4, 6.6, 8.3, 8.4; interface-check §7.5).
 *
 * Upserts, by FEN, the seven curated legend positions of plan 6.6 with their editorial columns (slug, title, blurb,
 * year, round, hero side, themes, time control, practice order) and verifies each with verifyPosition() against the
 * TRUSTED source score `content/positions/sources/<slug>.pgn` (every file carries a [Source] header). A verified row
 * gets the computed columns (startPly, prefixSans, legendMove*, legendMateMove, ecoCode, openingName) and verifiedAt;
 * a row that fails (or has no source file) is written isActive = false, not verified, outside the practice set, and
 * reported. Stage A: Morphy–Anderssen 1858 game 9 and Paulsen–Morphy 1857 have no score in the repo, so they are
 * written inactive until the owner supplies the two PGNs.
 *
 * Titles and blurbs are the design's own copy (DR/V3TryCatalogue.dc.html, DR/V3TryPosition.dc.html); nothing else is
 * authored here. Slugs are immutable: a row that already has a slug keeps it.
 *
 *   cd apps/web
 *   DATABASE_URL=<local> npx tsx scripts/backfill/legend-practice-seed.ts            # dry run
 *   DATABASE_URL=<local> npx tsx scripts/backfill/legend-practice-seed.ts --apply [--revalidate-url=http://localhost:3805]
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, type PrismaClient } from "@repo/db";
import { verifyPosition, type OpeningHit, type Side, type VerifyComputed } from "@repo/game-core/legend/verify";
import {
  isEntryPoint,
  openP8Db,
  parseP8Args,
  recordP8Backfill,
  reportFailure,
  revalidateTags,
} from "./p08-common";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const SOURCES_DIR = path.join(WEB_DIR, "content/positions/sources");

export interface PracticePosition {
  slug: string;
  fen: string;
  heroSide: Side;
  /** Display title (design copy). */
  title: string;
  blurb: string | null;
  year: number;
  eventRound: string | null;
  themes: string[];
  initialSec: number;
  incrementSec: number;
  /** 1..5 = the practice set; null = a legend-detail position. */
  practiceOrder: number | null;
  /** For a row this script inserts (the two legend-detail positions are not in the base seed). */
  whitePlayerName: string;
  blackPlayerName: string;
}

/** Plan 6.6 (positions table), in practice order then the two legend-detail positions. */
export const PRACTICE_POSITIONS: readonly PracticePosition[] = [
  {
    slug: "kasparov-topalov-1999", fen: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24", heroSide: "w",
    title: "Kasparov vs Topalov", blurb: "After 23…Qd6 the black king has walked to a7. Kasparov found a rook sacrifice that drags it across the board.",
    year: 1999, eventRound: "Round 4", themes: ["sacrifice"], initialSec: 300, incrementSec: 3, practiceOrder: 1,
    whitePlayerName: "Garry Kasparov", blackPlayerName: "Veselin Topalov",
  },
  {
    slug: "byrne-fischer-1956", fen: "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17", heroSide: "b",
    title: "D. Byrne vs Fischer", blurb: "The Game of the Century. Thirteen-year-old Fischer is about to give up his queen.",
    year: 1956, eventRound: null, themes: ["sacrifice"], initialSec: 300, incrementSec: 3, practiceOrder: 2,
    whitePlayerName: "Donald Byrne", blackPlayerName: "Bobby Fischer",
  },
  {
    slug: "anderssen-kieseritzky-1851", fen: "rnb1k1nr/p2p1ppp/8/1pbN1N1P/4PBP1/3P1Q2/PqP5/R4KR1 w kq - 0 18", heroSide: "w",
    title: "Anderssen vs Kieseritzky", blurb: "The Immortal Game. White is a rook down with both rooks hanging, and is winning.",
    year: 1851, eventRound: null, themes: ["attack"], initialSec: 600, incrementSec: 0, practiceOrder: 3,
    whitePlayerName: "Adolf Anderssen", blackPlayerName: "Lionel Kieseritzky",
  },
  {
    slug: "topalov-shirov-1998", fen: "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47", heroSide: "b",
    title: "Topalov vs Shirov", blurb: "Opposite bishops, a pawn down. Shirov found the most famous bishop move ever played.",
    year: 1998, eventRound: null, themes: ["endgame"], initialSec: 180, incrementSec: 2, practiceOrder: 4,
    whitePlayerName: "Veselin Topalov", blackPlayerName: "Alexei Shirov",
  },
  {
    slug: "opera-game", fen: "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10", heroSide: "w",
    title: "Morphy vs Brunswick & Isouard", blurb: "Played in a box at the opera. Black has just pushed b5; development beats material.",
    year: 1858, eventRound: null, themes: ["attack"], initialSec: 300, incrementSec: 3, practiceOrder: 5,
    whitePlayerName: "Paul Morphy", blackPlayerName: "Duke Karl of Brunswick and Count Isouard",
  },
  {
    slug: "morphy-anderssen-1858-game-9", fen: "r1bq1b1r/ppN2kpp/5N2/3pp3/2BnP3/4pQ2/PPP2PPP/R3K2R w KQ - 0 14", heroSide: "w",
    title: "Morphy vs Anderssen", blurb: null, year: 1858, eventRound: null, themes: ["attack"], initialSec: 600, incrementSec: 0,
    practiceOrder: null, whitePlayerName: "Paul Morphy", blackPlayerName: "Adolf Anderssen",
  },
  {
    slug: "paulsen-morphy-1857", fen: "4r1k1/p1pb1ppp/Qbp1r3/8/1P6/2Pq1B2/R2P1PPP/2B2RK1 b - - 0 17", heroSide: "b",
    title: "Paulsen vs Morphy", blurb: null, year: 1857, eventRound: null, themes: ["sacrifice"], initialSec: 300, incrementSec: 3,
    practiceOrder: null, whitePlayerName: "Paulsen", blackPlayerName: "Paul Morphy",
  },
];

/** The trusted score of a curated position, or null when the repo has none. */
export function readSource(slug: string, dir: string = SOURCES_DIR): string | null {
  const f = path.join(dir, `${slug}.pgn`);
  if (!existsSync(f)) return null;
  const pgn = readFileSync(f, "utf8");
  if (!/^\[Source "[^"]+"\]/m.test(pgn)) throw new Error(`${slug}.pgn has no [Source "…"] header`);
  return pgn;
}

/** The columns B11 manages, as they are in the database. */
export interface CurrentRow {
  id: bigint;
  slug: string | null;
  fen: string;
  pgn: string | null;
  title: string | null;
  blurb: string | null;
  year: number | null;
  eventRound: string | null;
  heroSide: string | null;
  themes: string[];
  defaultInitialSec: number | null;
  defaultIncrementSec: number | null;
  practiceOrder: number | null;
  startPly: number | null;
  prefixSans: string | null;
  legendMoveUci: string | null;
  legendMoveSan: string | null;
  legendMateMove: number | null;
  ecoCode: string | null;
  openingName: string | null;
  verifiedAt: Date | null;
  isActive: boolean;
}

const MANAGED = [
  "slug", "title", "blurb", "year", "eventRound", "heroSide", "themes", "defaultInitialSec", "defaultIncrementSec", "practiceOrder",
  "startPly", "prefixSans", "legendMoveUci", "legendMoveSan", "legendMateMove", "ecoCode", "openingName", "isActive", "pgn",
] as const;
type Managed = (typeof MANAGED)[number];
export type Desired = Pick<CurrentRow, Managed> & { verified: boolean };

export interface PlannedRow {
  slug: string;
  action: "insert" | "update" | "unchanged" | "conflict";
  ok: boolean;
  issues: string[];
  changed: string[];
  desired: Desired;
  currentId: bigint | null;
  /** verifiedAt to write (kept when already set and nothing computed changed). */
  verifiedAt: "keep" | "now" | null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Pure: what B11 writes for one curated position, given the current row (by FEN) and the slug owner (by slug). */
export function planPracticeRow(
  p: PracticePosition,
  current: CurrentRow | null,
  slugOwnerId: bigint | null,
  sourcePgn: string | null,
  openingAt: (epd: string) => OpeningHit | null,
): PlannedRow {
  const result = verifyPosition(
    { fen: p.fen, pgn: current?.pgn ?? null, heroSide: p.heroSide, practice: p.practiceOrder !== null, legendMoveUci: null, sourcePgn },
    { openingAt },
  );
  // A curated position verifies only against its trusted source (never the stored PGN alone).
  const ok = sourcePgn !== null && result.ok;
  const issues = sourcePgn === null ? ["No trusted source PGN in content/positions/sources"] : result.issues;
  const c: VerifyComputed = result.computed;
  const desired: Desired = {
    slug: current?.slug ?? p.slug,
    title: p.title,
    blurb: p.blurb,
    year: p.year,
    eventRound: p.eventRound,
    heroSide: p.heroSide,
    themes: p.themes,
    defaultInitialSec: p.initialSec,
    defaultIncrementSec: p.incrementSec,
    practiceOrder: ok ? p.practiceOrder : null,
    startPly: c.startPly,
    prefixSans: ok ? c.prefixSans : null,
    legendMoveUci: ok ? c.legendMoveUci : null,
    legendMoveSan: ok ? c.legendMoveSan : null,
    legendMateMove: ok ? c.legendMateMove : null,
    ecoCode: ok ? c.ecoCode : null,
    openingName: ok ? c.openingName : null,
    isActive: ok,
    pgn: current?.pgn ?? sourcePgn,
    verified: ok,
  };
  if (slugOwnerId !== null && (!current || slugOwnerId !== current.id) && !current?.slug) {
    return { slug: p.slug, action: "conflict", ok, issues: [...issues, `slug ${p.slug} belongs to another row`], changed: [], desired, currentId: current?.id ?? null, verifiedAt: null };
  }
  if (!current) {
    return { slug: p.slug, action: "insert", ok, issues, changed: [...MANAGED], desired, currentId: null, verifiedAt: ok ? "now" : null };
  }
  const changed = MANAGED.filter((k) => !same(desired[k], current[k]));
  const computedChanged = changed.some((k) => ["startPly", "prefixSans", "legendMoveUci", "legendMoveSan", "legendMateMove", "pgn"].includes(k));
  let verifiedAt: PlannedRow["verifiedAt"];
  if (!ok) verifiedAt = null;
  else verifiedAt = current.verifiedAt && !computedChanged ? "keep" : "now";
  const verifiedChanged = (verifiedAt === null) !== (current.verifiedAt === null) || (verifiedAt === "now" && current.verifiedAt !== null);
  if (verifiedChanged) changed.push("verifiedAt" as Managed);
  return { slug: desired.slug!, action: changed.length ? "update" : "unchanged", ok, issues, changed, desired, currentId: current.id, verifiedAt };
}

/** The deepest opening per EPD (P3's `openings.epd`). */
export async function loadOpeningIndex(db: Pick<PrismaClient, "$queryRaw">): Promise<(epd: string) => OpeningHit | null> {
  const rows = await db.$queryRaw<{ eco: string; name: string; epd: string; moveCount: number }[]>(Prisma.sql`
    SELECT eco, name, epd, "moveCount" FROM openings WHERE epd IS NOT NULL AND "isActive"`);
  const index = new Map<string, OpeningHit>();
  for (const r of rows) {
    const prev = index.get(r.epd);
    if (!prev || r.moveCount > prev.moveCount) index.set(r.epd, { eco: r.eco, name: r.name, moveCount: r.moveCount });
  }
  return (epd) => index.get(epd) ?? null;
}

const CURRENT_SELECT = {
  id: true, slug: true, fen: true, pgn: true, title: true, blurb: true, year: true, eventRound: true, heroSide: true, themes: true,
  defaultInitialSec: true, defaultIncrementSec: true, practiceOrder: true, startPly: true, prefixSans: true, legendMoveUci: true,
  legendMoveSan: true, legendMateMove: true, ecoCode: true, openingName: true, verifiedAt: true, isActive: true,
} as const;

export interface PracticeSeedReport {
  rows: PlannedRow[];
  counts: { insert: number; update: number; unchanged: number; conflict: number; verified: number; inactive: number };
  tags: string[];
}

export async function runPracticeSeed(db: PrismaClient, opts: { apply: boolean; now?: Date; sourcesDir?: string; log?: (l: string) => void }): Promise<PracticeSeedReport> {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? new Date();
  const openingAt = await loadOpeningIndex(db);
  const legends = await db.legend.findMany({ select: { id: true, name: true, slug: true } });
  const legendByName = new Map(legends.map((l) => [l.name, l]));
  const rows: PlannedRow[] = [];
  const tags = new Set<string>();
  for (const p of PRACTICE_POSITIONS) {
    const current = (await db.chessPosition.findUnique({ where: { fen: p.fen }, select: CURRENT_SELECT })) as CurrentRow | null;
    const owner = await db.chessPosition.findUnique({ where: { slug: p.slug }, select: { id: true } });
    const planned = planPracticeRow(p, current, owner?.id ?? null, readSource(p.slug, opts.sourcesDir), openingAt);
    rows.push(planned);
    log(`${planned.action.padEnd(9)} ${planned.slug}${planned.ok ? " (verified)" : ` (INACTIVE: ${planned.issues.join("; ")})`}${planned.changed.length && planned.action === "update" ? ` [${planned.changed.join(", ")}]` : ""}`);
    if (!opts.apply || planned.action === "unchanged" || planned.action === "conflict") continue;
    const columns: Omit<Desired, "verified"> = { ...planned.desired };
    delete (columns as Partial<Desired>).verified;
    const verifiedAt = planned.verifiedAt === "now" ? now : planned.verifiedAt === null ? null : undefined;
    if (planned.action === "insert") {
      const white = legendByName.get(p.whitePlayerName);
      const black = legendByName.get(p.blackPlayerName);
      await db.chessPosition.create({
        data: {
          ...columns,
          fen: p.fen,
          sideToMove: p.fen.split(" ")[1] === "b" ? "black" : "white",
          moveNumber: Number(p.fen.split(" ")[5]),
          whitePlayerName: p.whitePlayerName,
          blackPlayerName: p.blackPlayerName,
          whitePlayerId: white?.id ?? null,
          blackPlayerId: black?.id ?? null,
          sourceType: "legend-practice-seed",
          verifiedAt: verifiedAt ?? null,
        },
      });
    } else {
      await db.chessPosition.update({ where: { id: planned.currentId! }, data: { ...columns, ...(verifiedAt !== undefined ? { verifiedAt } : {}) } });
    }
    tags.add("positions").add(`position:${planned.slug}`).add("catalog-version").add("legends");
    for (const name of [p.whitePlayerName, p.blackPlayerName]) {
      const s = legendByName.get(name)?.slug;
      if (s) tags.add(`legend:${s}`);
    }
  }
  const counts = {
    insert: rows.filter((r) => r.action === "insert").length,
    update: rows.filter((r) => r.action === "update").length,
    unchanged: rows.filter((r) => r.action === "unchanged").length,
    conflict: rows.filter((r) => r.action === "conflict").length,
    verified: rows.filter((r) => r.ok).length,
    inactive: rows.filter((r) => !r.ok).length,
  };
  if (opts.apply && counts.insert + counts.update > 0) await recordP8Backfill(db, "legend_practice_seed", counts);
  return { rows, counts, tags: [...tags] };
}

async function main() {
  const cli = parseP8Args(process.argv.slice(2));
  const log = (l: string) => console.log(l);
  const { db } = await openP8Db(log);
  try {
    log(cli.apply ? "mode     APPLY" : "mode     dry run (pass --apply to write)");
    const r = await runPracticeSeed(db, { apply: cli.apply, log });
    log(`counts   ${JSON.stringify(r.counts)}`);
    // `catalog.verify_failed` (plan §10.2): the scripts run outside the app, so the message is the report line itself.
    for (const row of r.rows.filter((x) => !x.ok)) log(`report   catalog.verify_failed ${row.slug} is inactive: ${row.issues.join("; ")}`);
    if (r.counts.conflict > 0) process.exitCode = 1;
    if (cli.apply) for (const line of await revalidateTags(cli.options.get("revalidate-url"), r.tags)) log(line);
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) main().catch((err) => reportFailure("legend-practice-seed", err));

