/**
 * B12 · legend-portraits (phase-08 plan 6.4, D8-18 / LIC-6; interface-check §7.3).
 *
 * For each active legend, from `content/legends/portraits.json` (`[{slug, sourceUrl, fileUrl, licence, credit}]`,
 * owner-reviewed; stage A ships it EMPTY, so every legend renders initials):
 *   - an entry whose licence is in the allow-list (PD, CC0, CC-BY-*, CC-BY-SA-*): download `fileUrl`, resize to
 *     96 px and 256 px square WebP (sharp), upload `legends/<slug>/portrait-<sha8>-{96,256}.webp` (immutable), set
 *     profilePhotoUrl (the 256 URL), portraitSource, portraitLicence, portraitCredit;
 *   - no entry, or a licence outside the allow-list: profilePhotoUrl and the three portrait columns become NULL.
 * Predicate: the row differs from what it should be (URL not on the media host, a changed source, licence or credit),
 * so a second --apply changes 0 rows and downloads nothing. Check: every non-NULL profilePhotoUrl is on the media
 * host and has a licence and a credit.
 *
 *   DATABASE_URL=<local> npx tsx scripts/backfill/legend-portraits.ts --store=dir:/tmp/media [--apply]
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, type PrismaClient } from "@repo/db";
import { z } from "zod";
import { storeFromOption, IMMUTABLE_CACHE, sha256Hex, type ObjectStore } from "./r2-store";
import { isEntryPoint, openP8Db, parseP8Args, recordP8Backfill, reportFailure, revalidateTags } from "./p08-common";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const PORTRAITS_FILE = path.join(WEB_DIR, "content/legends/portraits.json");
export const PORTRAIT_SIZES = [96, 256] as const;

/** PD, CC0, CC-BY-<version>, CC-BY-SA-<version> (D8-18). Anything else → initials. */
export function licenceAllowed(licence: string): boolean {
  return /^(PD|CC0|CC-BY-\d(\.\d)?|CC-BY-SA-\d(\.\d)?)$/.test(licence.trim());
}

export const PortraitEntry = z.strictObject({
  slug: z.string().regex(/^[a-z0-9-]{1,80}$/),
  /** The source page (Wikimedia file page, …), shown in the credit. */
  sourceUrl: z.url().max(300),
  /** The image file itself (https, or file: for a local copy). */
  fileUrl: z.string().max(500).refine((u) => /^(https:|file:)/.test(u), "https: or file: URL"),
  licence: z.string().min(2).max(40),
  credit: z.string().min(2).max(160),
});
export type PortraitEntry = z.infer<typeof PortraitEntry>;
export const PortraitsFile = z.array(PortraitEntry).superRefine((list, ctx) => {
  const seen = new Set<string>();
  for (const e of list) {
    if (seen.has(e.slug)) ctx.addIssue({ code: "custom", message: `duplicate slug ${e.slug}` });
    seen.add(e.slug);
  }
});

export async function loadPortraits(file: string = PORTRAITS_FILE): Promise<PortraitEntry[]> {
  return PortraitsFile.parse(JSON.parse(await readFile(file, "utf8")));
}

export interface LegendPortraitRow {
  id: bigint;
  slug: string | null;
  name: string;
  profilePhotoUrl: string | null;
  portraitSource: string | null;
  portraitLicence: string | null;
  portraitCredit: string | null;
}

export type PortraitPlan =
  | { kind: "unchanged" }
  | { kind: "clear"; reason: string }
  | { kind: "set"; entry: PortraitEntry };

/** Pure: what one legend needs. `mediaBase` = the store's public base (NEXT_PUBLIC_MEDIA_URL). */
export function planPortrait(row: LegendPortraitRow, entry: PortraitEntry | undefined, mediaBase: string): PortraitPlan {
  const onHost = !!row.profilePhotoUrl && row.profilePhotoUrl.startsWith(`${mediaBase.replace(/\/+$/, "")}/legends/${row.slug}/portrait-`);
  if (!entry || !licenceAllowed(entry.licence)) {
    const empty = row.profilePhotoUrl === null && row.portraitSource === null && row.portraitLicence === null && row.portraitCredit === null;
    return empty ? { kind: "unchanged" } : { kind: "clear", reason: entry ? `licence ${entry.licence} is not allowed` : "no portrait entry" };
  }
  const same = onHost && row.portraitSource === entry.sourceUrl && row.portraitLicence === entry.licence && row.portraitCredit === entry.credit;
  return same ? { kind: "unchanged" } : { kind: "set", entry };
}

export type FetchBytes = (url: string) => Promise<Uint8Array>;

/** https: through fetch (30 s timeout); file: from disk. */
export const defaultFetchBytes: FetchBytes = async (url) => {
  if (url.startsWith("file:")) return new Uint8Array(await readFile(fileURLToPath(url)));
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), headers: { "user-agent": "replay-chess-content-script" } });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
};

/** The two square WebP renditions (sharp, cover crop from the top: portraits keep the face). */
export async function renditions(bytes: Uint8Array): Promise<Record<(typeof PORTRAIT_SIZES)[number], Uint8Array>> {
  const sharp = (await import("sharp")).default;
  const out = {} as Record<(typeof PORTRAIT_SIZES)[number], Uint8Array>;
  for (const size of PORTRAIT_SIZES) {
    out[size] = new Uint8Array(await sharp(bytes).resize(size, size, { fit: "cover", position: "top" }).webp({ quality: 82 }).toBuffer());
  }
  return out;
}

export interface PortraitReport {
  set: string[];
  cleared: string[];
  unchanged: number;
  skippedNoSlug: string[];
  tags: string[];
}

export async function runPortraits(
  db: PrismaClient,
  store: ObjectStore,
  entries: readonly PortraitEntry[],
  opts: { apply: boolean; mediaBase: string; fetchBytes?: FetchBytes; log?: (l: string) => void },
): Promise<PortraitReport> {
  const fetchBytes = opts.fetchBytes ?? defaultFetchBytes;
  const bySlug = new Map(entries.map((e) => [e.slug, e]));
  const rows = await db.legend.findMany({
    where: { isActive: true },
    select: { id: true, slug: true, name: true, profilePhotoUrl: true, portraitSource: true, portraitLicence: true, portraitCredit: true },
    orderBy: { id: "asc" },
  });
  const report: PortraitReport = { set: [], cleared: [], unchanged: 0, skippedNoSlug: [], tags: [] };
  for (const row of rows) {
    if (!row.slug) {
      report.skippedNoSlug.push(row.name);
      continue;
    }
    const plan = planPortrait(row, bySlug.get(row.slug), opts.mediaBase);
    if (plan.kind === "unchanged") {
      report.unchanged++;
      continue;
    }
    if (plan.kind === "clear") {
      report.cleared.push(`${row.slug} (${plan.reason})`);
      if (opts.apply) {
        await db.legend.update({ where: { id: row.id }, data: { profilePhotoUrl: null, portraitSource: null, portraitLicence: null, portraitCredit: null } });
      }
    } else {
      report.set.push(row.slug);
      if (opts.apply) {
        const bytes = await fetchBytes(plan.entry.fileUrl);
        const sha8 = sha256Hex(bytes).slice(0, 8);
        const files = await renditions(bytes);
        for (const size of PORTRAIT_SIZES) {
          await store.put(`legends/${row.slug}/portrait-${sha8}-${size}.webp`, files[size], { contentType: "image/webp", cacheControl: IMMUTABLE_CACHE });
        }
        await db.legend.update({
          where: { id: row.id },
          data: {
            profilePhotoUrl: store.publicUrl(`legends/${row.slug}/portrait-${sha8}-256.webp`),
            portraitSource: plan.entry.sourceUrl,
            portraitLicence: plan.entry.licence,
            portraitCredit: plan.entry.credit,
          },
        });
      }
    }
    report.tags.push("legends", `legend:${row.slug}`);
    opts.log?.(`${plan.kind.padEnd(9)} ${row.slug}`);
  }
  if (report.tags.length) report.tags.push("catalog-version");
  report.tags = [...new Set(report.tags)];
  return report;
}

/** Every non-NULL profilePhotoUrl is on the media host and has a licence and a credit. Returns the offending names. */
export async function portraitChecks(db: Pick<PrismaClient, "$queryRaw">, mediaBase: string): Promise<string[]> {
  const base = `${mediaBase.replace(/\/+$/, "")}/`;
  const rows = await db.$queryRaw<{ name: string }[]>(Prisma.sql`
    SELECT name FROM legends WHERE "isActive" AND "profilePhotoUrl" IS NOT NULL
       AND (left("profilePhotoUrl", ${base.length}::int) <> ${base} OR "portraitLicence" IS NULL OR "portraitCredit" IS NULL)
     ORDER BY id`);
  return rows.map((r) => r.name);
}

async function main() {
  const cli = parseP8Args(process.argv.slice(2), { options: ["store", "portraits"] });
  const log = (l: string) => console.log(l);
  const store = await storeFromOption(cli.options.get("store"));
  const mediaBase = store.publicUrl("x").replace(/\/x$/, "");
  const entries = await loadPortraits(cli.options.get("portraits") ?? PORTRAITS_FILE);
  const { db } = await openP8Db(log);
  try {
    log(`store    ${store.kind}; ${entries.length} portrait entr${entries.length === 1 ? "y" : "ies"}`);
    log(cli.apply ? "mode     APPLY" : "mode     dry run (pass --apply to write)");
    const r = await runPortraits(db, store, entries, { apply: cli.apply, mediaBase, log });
    log(`counts   set ${r.set.length}, cleared ${r.cleared.length}, unchanged ${r.unchanged}${r.skippedNoSlug.length ? `, no slug yet ${r.skippedNoSlug.length} (run catalog-keys first)` : ""}`);
    if (cli.apply) {
      if (r.set.length + r.cleared.length > 0) await recordP8Backfill(db, "legend_portraits", { set: r.set.length, cleared: r.cleared.length });
      const bad = await portraitChecks(db, mediaBase);
      log(`check    ${bad.length === 0 ? "every portrait is on the media host with a licence and a credit" : `FAILED: ${bad.join(", ")}`}`);
      if (bad.length) process.exitCode = 1;
      for (const line of await revalidateTags(cli.options.get("revalidate-url"), r.tags)) log(line);
    }
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) main().catch((err) => reportFailure("legend-portraits", err));
