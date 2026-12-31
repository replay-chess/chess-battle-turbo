/**
 * J8 (notes part) · openings/enrich (phase-08 plan 6.4 J8, 6.6): `drillLine` + `moveNotes` for the curated openings
 * from `content/openings/notes/<slug>.json` (`{slug, source, drillLine, mentions, notes}`).
 *
 * Checks, per file (any failure skips that opening and sets exit code 1):
 *   - the slug is an active mainline opening;
 *   - `drillLine` starts with the UCI of the opening's own `pgn` and replays legally from the start position;
 *   - one note per ply of the drill line (MoveNotesV1, ≤ 200 chars each, ≤ 4 KB);
 *   - every opening name the notes mention (`mentions`) is an `openings.name` (R-CO-03: names only from the ECO table),
 *     and appears in the notes or is the opening's own name.
 * Writes only when the stored drillLine / moveNotes differ, so a second --apply changes 0 rows. One audit row per
 * applied run; INT-R tags `openings`, `opening:<slug>`, `catalog-version` with --revalidate-url.
 *
 *   DATABASE_URL=<local> npx tsx scripts/openings/enrich.ts [--apply] [--revalidate-url=http://localhost:3805]
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Chess } from "chess.js";
import { Prisma, type PrismaClient } from "@repo/db";
import { buildMoveNotes, type MoveNotesV1 } from "@repo/db/json";
import { z } from "zod";
import { isEntryPoint, openP8Db, parseP8Args, recordP8Backfill, reportFailure, revalidateTags } from "../backfill/p08-common";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const NOTES_DIR = path.join(WEB_DIR, "content/openings/notes");

export const OpeningNotesFile = z.strictObject({
  slug: z.string().regex(/^[a-z0-9-]{1,100}$/),
  source: z.string().min(3).max(300),
  drillLine: z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?( [a-h][1-8][a-h][1-8][qrbn]?)*$/).max(240),
  mentions: z.array(z.string().min(2).max(120)).max(20),
  notes: z.array(z.string()),
});
export type OpeningNotesFile = z.infer<typeof OpeningNotesFile>;

/** UCI of a PGN movetext from the start position (throws on an illegal move). */
export function pgnUcis(pgn: string): string[] {
  const c = new Chess();
  c.loadPgn(pgn);
  return c.history({ verbose: true }).map((m) => m.from + m.to + (m.promotion ?? ""));
}

/** Replays a UCI line from the start; returns the first illegal index or -1. */
export function illegalAt(line: readonly string[]): number {
  const c = new Chess();
  for (let i = 0; i < line.length; i++) {
    const u = line[i]!;
    try {
      c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    } catch {
      return i;
    }
  }
  return -1;
}

export interface OpeningRow {
  id: bigint;
  slug: string | null;
  name: string;
  pgn: string;
  isMainline: boolean;
  isActive: boolean;
  drillLine: string | null;
  moveNotes: unknown;
}

export type EnrichPlan =
  | { slug: string; action: "update" | "unchanged"; drillLine: string; moveNotes: MoveNotesV1; issues: [] }
  | { slug: string; action: "invalid"; issues: string[] };

/** Pure: checks one notes file against its opening row and the known opening names. */
export function planEnrich(file: OpeningNotesFile, row: OpeningRow | null, knownNames: ReadonlySet<string>): EnrichPlan {
  const issues: string[] = [];
  if (!row || !row.isActive) return { slug: file.slug, action: "invalid", issues: [`no active opening with slug ${file.slug}`] };
  if (!row.isMainline) issues.push(`${file.slug} is not the mainline row of "${row.name}"`);
  const line = file.drillLine.split(" ");
  let book: string[] = [];
  try {
    book = pgnUcis(row.pgn);
  } catch (err) {
    issues.push(`the opening's pgn does not replay: ${(err as Error).message}`);
  }
  if (book.some((u, i) => line[i] !== u)) issues.push(`drillLine does not start with the opening's moves (${book.join(" ")})`);
  const bad = illegalAt(line);
  if (bad >= 0) issues.push(`drillLine move ${bad + 1} (${line[bad]}) is illegal`);
  let notes: MoveNotesV1 | null = null;
  try {
    notes = buildMoveNotes({ v: 1, notes: file.notes }, line.length);
  } catch (err) {
    issues.push((err as Error).message.split("\n")[0]!);
  }
  const prose = file.notes.join(" ");
  for (const m of file.mentions) {
    if (!knownNames.has(m)) issues.push(`"${m}" is not an openings.name`);
    const tail = m.includes(":") ? m.split(":").at(-1)!.trim() : m;
    const short = tail.replace(/ Game$/, "");
    if (m !== row.name && !prose.includes(tail) && !prose.includes(short)) issues.push(`"${m}" is listed in mentions but not named in the notes`);
  }
  if (issues.length || !notes) return { slug: file.slug, action: "invalid", issues };
  const same = row.drillLine === file.drillLine && JSON.stringify(row.moveNotes) === JSON.stringify(notes);
  return { slug: file.slug, action: same ? "unchanged" : "update", drillLine: file.drillLine, moveNotes: notes, issues: [] };
}

export function readNotesFiles(dir: string = NOTES_DIR): OpeningNotesFile[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const parsed = OpeningNotesFile.parse(JSON.parse(readFileSync(path.join(dir, f), "utf8")));
      if (`${parsed.slug}.json` !== f) throw new Error(`${f}: the file name must be <slug>.json (slug ${parsed.slug})`);
      return parsed;
    });
}

export async function runEnrich(db: PrismaClient, opts: { apply: boolean; dir?: string; log?: (l: string) => void }) {
  const files = readNotesFiles(opts.dir);
  const plans: EnrichPlan[] = [];
  const tags: string[] = [];
  for (const file of files) {
    const row = (await db.opening.findUnique({
      where: { slug: file.slug },
      select: { id: true, slug: true, name: true, pgn: true, isMainline: true, isActive: true, drillLine: true, moveNotes: true },
    })) as OpeningRow | null;
    const names = file.mentions.length
      ? new Set((await db.$queryRaw<{ name: string }[]>(Prisma.sql`SELECT DISTINCT name FROM openings WHERE name = ANY(${file.mentions}::text[])`)).map((r) => r.name))
      : new Set<string>();
    const plan = planEnrich(file, row, names);
    plans.push(plan);
    opts.log?.(`${plan.action.padEnd(9)} ${file.slug}${plan.issues.length ? `: ${plan.issues.join("; ")}` : ""}`);
    if (opts.apply && plan.action === "update" && row) {
      await db.opening.update({ where: { id: row.id }, data: { drillLine: plan.drillLine, moveNotes: plan.moveNotes } });
      tags.push("openings", `opening:${file.slug}`, "catalog-version");
    }
  }
  const counts = {
    files: files.length,
    update: plans.filter((p) => p.action === "update").length,
    unchanged: plans.filter((p) => p.action === "unchanged").length,
    invalid: plans.filter((p) => p.action === "invalid").length,
  };
  if (opts.apply && counts.update > 0) await recordP8Backfill(db, "openings_enrich", counts);
  return { plans, counts, tags: [...new Set(tags)] };
}

async function main() {
  const cli = parseP8Args(process.argv.slice(2));
  const log = (l: string) => console.log(l);
  const { db } = await openP8Db(log);
  try {
    log(cli.apply ? "mode     APPLY" : "mode     dry run (pass --apply to write)");
    const r = await runEnrich(db, { apply: cli.apply, log });
    log(`counts   ${JSON.stringify(r.counts)}`);
    if (r.counts.invalid > 0) process.exitCode = 1;
    if (cli.apply) for (const line of await revalidateTags(cli.options.get("revalidate-url"), r.tags)) log(line);
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) main().catch((err) => reportFailure("openings-enrich", err));
