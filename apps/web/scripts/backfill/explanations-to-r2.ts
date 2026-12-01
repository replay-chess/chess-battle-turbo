/**
 * B4 · explanations-to-r2 (phase-08 plan 6.4, D8-7; interface-check §7.3).
 *
 * Moves `chess_positions.explanation` and `openings.explanation` (the authored narration JSON, ~20 KB a row) to the
 * media bucket as `explanations/{position|opening}/<referenceId>.v1.json` (Content-Type application/json,
 * Cache-Control public, max-age=31536000, immutable), then sets `explanationUrl` and `hasExplanation = true`.
 *
 *   - predicate `explanation IS NOT NULL AND "explanationUrl" IS NULL`, keyset batches of 500;
 *   - the object is the canonical JSON of the stored value (JSON.stringify of the jsonb as Postgres returns it); after
 *     the upload it is downloaded again and its SHA-256 must equal the canonical JSON's before the row is updated;
 *   - `--verify` re-checks every row that has an explanationUrl (SHA-256 of the DB JSON = SHA-256 of the object) and
 *     that count(hasExplanation) = count(explanation IS NOT NULL);
 *   - the store is chosen with `--store=dir:<path>` (a local directory standing in for the bucket; stage A) or
 *     `--store=r2` (the real bucket; stage B only). There is no default store.
 * The JSON columns are not dropped here: that is contract step C5 (owner confirmation, plan 6.3).
 *
 *   DATABASE_URL=<local> npx tsx scripts/backfill/explanations-to-r2.ts --store=dir:/tmp/media [--apply] [--verify]
 */
import { Prisma, type PrismaClient } from "@repo/db";
import { storeFromOption, IMMUTABLE_CACHE, sha256Hex, type ObjectStore } from "./r2-store";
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

export type ExplanationTable = "chess_positions" | "openings";
const KIND: Record<ExplanationTable, "position" | "opening"> = { chess_positions: "position", openings: "opening" };

export function explanationKey(table: ExplanationTable, referenceId: string): string {
  return `explanations/${KIND[table]}/${referenceId}.v1.json`;
}

/** The canonical bytes of a stored explanation (compact JSON of the jsonb value). */
export function canonicalJson(jsonbText: string): string {
  return JSON.stringify(JSON.parse(jsonbText));
}

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;
type Row = { id: bigint; ref: string; slug: string | null; json: string };

function candidates(table: ExplanationTable, cursor: bigint, limit: number): Prisma.Sql {
  const t = Prisma.raw(`"${table}"`);
  return Prisma.sql`SELECT id, "referenceId" AS ref, slug, explanation::text AS json FROM ${t}
     WHERE explanation IS NOT NULL AND "explanationUrl" IS NULL AND id > ${cursor} ORDER BY id LIMIT ${limit}`;
}

export interface MoveReport {
  candidates: Record<ExplanationTable, number>;
  moved: Record<ExplanationTable, number>;
  mismatches: string[];
  tags: string[];
}

export async function countCandidates(db: Db): Promise<Record<ExplanationTable, number>> {
  const [r] = await db.$queryRaw<{ p: bigint; o: bigint }[]>(Prisma.sql`
    SELECT (SELECT count(*) FROM chess_positions WHERE explanation IS NOT NULL AND "explanationUrl" IS NULL) AS p,
           (SELECT count(*) FROM openings WHERE explanation IS NOT NULL AND "explanationUrl" IS NULL) AS o`);
  return { chess_positions: Number(r!.p), openings: Number(r!.o) };
}

/** Upload, re-download, compare, then mark the row. Idempotent: a moved row no longer matches the predicate. */
export async function moveExplanations(db: Db, store: ObjectStore, opts: { apply: boolean; log?: (l: string) => void }): Promise<MoveReport> {
  const report: MoveReport = { candidates: await countCandidates(db), moved: { chess_positions: 0, openings: 0 }, mismatches: [], tags: [] };
  if (!opts.apply) return report;
  for (const table of ["chess_positions", "openings"] as const) {
    await eachBatch(async (cursor, limit) => {
      const rows = await db.$queryRaw<Row[]>(candidates(table, cursor, limit));
      for (const r of rows) {
        const key = explanationKey(table, r.ref);
        const body = canonicalJson(r.json);
        await store.put(key, new TextEncoder().encode(body), { contentType: "application/json", cacheControl: IMMUTABLE_CACHE });
        const back = await store.get(key);
        if (!back || sha256Hex(back) !== sha256Hex(body)) {
          report.mismatches.push(`${table} ${r.ref}: the stored object does not match the database JSON`);
          continue;
        }
        const t = Prisma.raw(`"${table}"`);
        const n = await db.$executeRaw(Prisma.sql`
          UPDATE ${t} SET "explanationUrl" = ${store.publicUrl(key)}, "hasExplanation" = true, "updatedAt" = now()
           WHERE id = ${r.id} AND "explanationUrl" IS NULL`);
        if (n === 1) {
          report.moved[table]++;
          report.tags.push(table === "openings" ? "openings" : "positions", ...(r.slug ? [`${KIND[table]}:${r.slug}`] : []));
        }
      }
      opts.log?.(`${table}: batch of ${rows.length}`);
      return { last: rows.at(-1)?.id ?? null, size: rows.length };
    }, BATCH_SIZE);
  }
  if (report.tags.length) report.tags.push("catalog-version");
  report.tags = [...new Set(report.tags)];
  return report;
}

export interface VerifyReport {
  checked: number;
  mismatches: string[];
  counts: Record<ExplanationTable, { withJson: number; flagged: number }>;
  ok: boolean;
}

/** SHA-256 of every moved row's DB JSON against its object, and count(hasExplanation) = count(explanation). */
export async function verifyExplanations(db: Db, store: ObjectStore): Promise<VerifyReport> {
  const out: VerifyReport = { checked: 0, mismatches: [], counts: { chess_positions: { withJson: 0, flagged: 0 }, openings: { withJson: 0, flagged: 0 } }, ok: true };
  for (const table of ["chess_positions", "openings"] as const) {
    const t = Prisma.raw(`"${table}"`);
    const [c] = await db.$queryRaw<{ j: bigint; f: bigint }[]>(Prisma.sql`
      SELECT count(*) FILTER (WHERE explanation IS NOT NULL) AS j, count(*) FILTER (WHERE "hasExplanation") AS f FROM ${t}`);
    out.counts[table] = { withJson: Number(c!.j), flagged: Number(c!.f) };
    await eachBatch(async (cursor, limit) => {
      const rows = await db.$queryRaw<(Row & { url: string })[]>(Prisma.sql`
        SELECT id, "referenceId" AS ref, slug, explanation::text AS json, "explanationUrl" AS url FROM ${t}
         WHERE "explanationUrl" IS NOT NULL AND explanation IS NOT NULL AND id > ${cursor} ORDER BY id LIMIT ${limit}`);
      for (const r of rows) {
        out.checked++;
        const key = explanationKey(table, r.ref);
        const obj = await store.get(key);
        if (store.publicUrl(key) !== r.url) out.mismatches.push(`${table} ${r.ref}: explanationUrl is not the object's URL`);
        else if (!obj || sha256Hex(obj) !== sha256Hex(canonicalJson(r.json))) out.mismatches.push(`${table} ${r.ref}: SHA-256 differs`);
      }
      return { last: rows.at(-1)?.id ?? null, size: rows.length };
    }, BATCH_SIZE);
  }
  out.ok = out.mismatches.length === 0 && out.counts.chess_positions.withJson === out.counts.chess_positions.flagged && out.counts.openings.withJson === out.counts.openings.flagged;
  return out;
}

async function main() {
  const cli = parseP8Args(process.argv.slice(2), { flags: ["--verify"], options: ["store"] });
  const log = (l: string) => console.log(l);
  const store = await storeFromOption(cli.options.get("store"));
  const { db } = await openP8Db(log);
  try {
    log(`store    ${store.kind}`);
    log(cli.apply ? "mode     APPLY" : "mode     dry run (pass --apply to write)");
    const r = await moveExplanations(db, store, { apply: cli.apply, log });
    log(`candidates ${JSON.stringify(r.candidates)}${cli.apply ? `; moved ${JSON.stringify(r.moved)}` : ""}`);
    for (const m of r.mismatches) log(`MISMATCH ${m}`);
    if (cli.apply && r.moved.chess_positions + r.moved.openings > 0) {
      await recordP8Backfill(db, "explanations_to_r2", { positions: r.moved.chess_positions, openings: r.moved.openings, mismatches: r.mismatches.length });
    }
    if (cli.apply || cli.flags.has("--verify")) {
      const v = await verifyExplanations(db, store);
      log(`verify   checked ${v.checked}; counts ${JSON.stringify(v.counts)}; ${v.ok ? "SHA-256 OK" : `FAILED (${v.mismatches.length})`}`);
      for (const m of v.mismatches) log(`MISMATCH ${m}`);
      if (!v.ok) process.exitCode = 1;
    }
    if (r.mismatches.length) process.exitCode = 1;
    if (cli.apply) for (const line of await revalidateTags(cli.options.get("revalidate-url"), r.tags)) log(line);
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) main().catch((err) => reportFailure("explanations-to-r2", err));
