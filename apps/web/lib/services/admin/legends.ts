// Admin legend writes (phase-12 plan §7.3 ADM-6b, ADM-7; §4.12; CF LIC-6). Bio = `shortDescription`, style =
// `playingStyle`. A name another legend holds → 409 `conflict {reason: "name_taken"}` with the field copy "Another legend
// already has this name." Updates need `If-Match` (412 on a stale version).
//
// Portraits: a new `profilePhotoUrl` is accepted only under `legends/<ref>/` on the media host and after a HEAD
// (lib/services/admin/uploads.ts); it needs a licence, and a source unless the licence is `own` (the zod refinements of
// `LegendPatch`; re-checked here against the stored values for partial patches). The credit P8's public portrait rule
// reads (`portraitCredit`, D8-18) is written from the licence and the source's host, so every portrait records its source
// and licence. A new legend is created hidden (`isVisible = false`, like the scraper's): P8's visibility rules decide.
import "server-only";
import type { AdminLegendRow, LegendCreate, LegendPatch, PortraitLicence } from "@repo/contracts/http/admin";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { bumpedUpdatedAtSql, staleVersion, versionSql } from "@/lib/admin/if-match";
import { eraKeyOf, slugify, uniqueSlug } from "@/lib/catalog/slug";
import { tagsFor } from "@/lib/catalog/tags";
import { getAdminLegendRow, toAdminLegendRow } from "@/lib/data/admin/legends";
import { isUniqueViolation, newRef, type Tx } from "./positions";
import { verifyPortraitObject } from "./uploads";

export const NAME_TAKEN_MESSAGE = "Another legend already has this name.";

export const LICENCE_LABELS: Record<PortraitLicence, string> = {
  public_domain: "Public domain",
  cc_by: "CC BY",
  cc_by_sa: "CC BY-SA",
  own: "Own photo",
  permission: "Used with permission",
};

/** "Public domain · commons.wikimedia.org" (≤ 160, P8's credit column). */
export function portraitCredit(licence: PortraitLicence, source: string | null): string {
  let host = "";
  if (source) {
    try {
      host = new URL(source).host;
    } catch {
      host = "";
    }
  }
  return (host ? `${LICENCE_LABELS[licence]} · ${host}` : LICENCE_LABELS[licence]).slice(0, 160);
}

const nameTaken = () =>
  new ApiError("conflict", { message: NAME_TAKEN_MESSAGE, fields: { name: NAME_TAKEN_MESSAGE }, details: { reason: "name_taken" } });

async function assertNameFree(tx: Tx, name: string, exceptId: bigint | null): Promise<void> {
  const rows = await tx.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM legends WHERE lower(name) = lower(${name}) ${exceptId === null ? Prisma.empty : Prisma.sql`AND id <> ${exceptId}`}`);
  if (rows[0]?.n) throw nameTaken();
}

export type LegendWriteResult = {
  row: AdminLegendRow;
  slug: string | null;
  /** Non-portrait field names that changed (`admin.legend_updated`). */
  fields: string[];
  /** The portrait changed (`admin.legend_portrait_replaced`), with its licence. */
  portrait: { licence: PortraitLicence } | null;
  tags: string[];
};

/** ADM-6b. */
export async function createLegend(tx: Tx, body: LegendCreate, now: Date): Promise<LegendWriteResult> {
  await assertNameFree(tx, body.name, null);
  const taken = await tx.$queryRaw<{ slug: string }[]>(Prisma.sql`SELECT slug FROM legends WHERE slug IS NOT NULL`);
  const slug = uniqueSlug(slugify(body.name), new Set(taken.map((t) => t.slug)));
  const ref = newRef();
  try {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO legends ("referenceId", name, era, "eraKey", "playingStyle", "shortDescription", slug, "isActive", "isVisible",
                           "createdAt", "updatedAt")
      VALUES (${ref}, ${body.name}, ${body.era}, ${eraKeyOf(body.era)}, ${body.style || null}, ${body.bio}, ${slug}, true, false, ${now}, ${now})`);
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken();
    throw err;
  }
  const row = (await getAdminLegendRow(tx, ref))!;
  return {
    row: toAdminLegendRow(row),
    slug,
    fields: ["name", "era", "bio", ...(body.style ? ["style"] : [])],
    portrait: null,
    tags: tagsFor({ kind: "legend", slug }),
  };
}

/** ADM-7. */
export async function updateLegend(tx: Tx, ref: string, version: number, body: LegendPatch, now: Date): Promise<LegendWriteResult> {
  const locked = await tx.$queryRaw<{ id: bigint; version: bigint }[]>(Prisma.sql`
    SELECT l.id, ${versionSql("l")} AS version FROM legends l WHERE l."referenceId" = ${ref} FOR UPDATE`);
  const current = locked[0];
  if (!current) throw new ApiError("not_found", { message: "That legend does not exist." });
  if (Number(current.version) !== version) throw staleVersion(Number(current.version));
  const before = (await getAdminLegendRow(tx, ref))!;

  const sets: Prisma.Sql[] = [];
  const fields: string[] = [];
  if (body.name !== undefined && body.name !== before.name) {
    await assertNameFree(tx, body.name, current.id);
    sets.push(Prisma.sql`name = ${body.name}`);
    fields.push("name");
  }
  if (body.era !== undefined && body.era !== before.era) {
    sets.push(Prisma.sql`era = ${body.era}, "eraKey" = ${eraKeyOf(body.era)}`);
    fields.push("era");
  }
  if (body.style !== undefined && (body.style || null) !== before.playingStyle) {
    sets.push(Prisma.sql`"playingStyle" = ${body.style || null}`);
    fields.push("style");
  }
  if (body.bio !== undefined && body.bio !== (before.shortDescription ?? "")) {
    sets.push(Prisma.sql`"shortDescription" = ${body.bio}`);
    fields.push("bio");
  }

  let portrait: LegendWriteResult["portrait"] = null;
  const touchesPortrait = body.profilePhotoUrl !== undefined || body.portraitLicence !== undefined || body.portraitSource !== undefined;
  if (touchesPortrait) {
    const url = body.profilePhotoUrl !== undefined ? body.profilePhotoUrl : before.profilePhotoUrl;
    const licence = (body.portraitLicence !== undefined ? body.portraitLicence : before.portraitLicence) as PortraitLicence | null;
    const source = body.portraitSource !== undefined ? body.portraitSource : before.portraitSource;
    if (url) {
      if (!licence) throw new ApiError("validation_failed", { fields: { portraitLicence: "Pick the portrait's licence." } });
      if (licence !== "own" && !source) throw new ApiError("validation_failed", { fields: { portraitSource: "Add where the portrait came from." } });
    }
    if (body.profilePhotoUrl !== undefined && body.profilePhotoUrl !== before.profilePhotoUrl) {
      if (body.profilePhotoUrl !== null) await verifyPortraitObject(body.profilePhotoUrl, ref);
      sets.push(Prisma.sql`"profilePhotoUrl" = ${body.profilePhotoUrl}`);
      if (body.profilePhotoUrl !== null && licence) portrait = { licence };
    }
    sets.push(Prisma.sql`"portraitLicence" = ${licence}, "portraitSource" = ${source},
                         "portraitCredit" = ${url && licence ? portraitCredit(licence, source) : null}`);
    for (const f of ["portraitLicence", "portraitSource"] as const) if (body[f] !== undefined && body[f] !== before[f]) fields.push(f);
  }
  if (!sets.length) return { row: toAdminLegendRow(before), slug: before.slug, fields: [], portrait: null, tags: [] };
  sets.push(Prisma.sql`"updatedAt" = ${bumpedUpdatedAtSql("l", now)}`);
  try {
    await tx.$executeRaw(Prisma.sql`UPDATE legends l SET ${Prisma.join(sets, ", ")} WHERE l.id = ${current.id}`);
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken();
    throw err;
  }
  const after = (await getAdminLegendRow(tx, ref))!;
  return { row: toAdminLegendRow(after), slug: after.slug, fields, portrait, tags: tagsFor({ kind: "legend", slug: after.slug }) };
}

/** The legend exists (ADM-9 checks it before presigning). */
export async function legendExists(tx: Tx, ref: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM legends WHERE "referenceId" = ${ref}`);
  return Boolean(rows[0]?.n);
}

/**
 * ADM-6b/7's path purge (§7.3): `/legends`, `/legends/<slug>`, `/sitemap-legends.xml`. Await it in the route handler after
 * the commit, NOT in route()'s `after()` (Next flushes a handler's revalidations with its response; see
 * lib/admin/admin-action.server.ts `afterAdminWrite`). Never throws.
 */
export async function revalidateLegendPages(slug: string | null): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/legends");
    if (slug) revalidatePath(`/legends/${slug}`);
    revalidatePath("/sitemap-legends.xml");
  } catch {
    // Outside a Next request (tests, scripts) there is no path cache; the tag purge already ran.
  }
}
