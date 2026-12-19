// ADM-6 (GET half) `GET /api/admin/legends?cursor&limit` (phase-08 plan §7.4): every legend — hidden ones included —
// with the columns today's admin pages read, so CAT-1 could go slim. Keyset by name then id. Admin only, `no-store`.
// P12 adds POST/PATCH/DELETE.
// P12 (phase-12 plan §7.3 ADM-6a/6b): the GET rows also carry `portraitSource`, `portraitLicence` and `version`
// (`updatedAt` epoch ms, the If-Match value); ADM-6b `POST` creates a legend (v3 console, `admin-v3` gate).
import { decodeCursor, encodeCursor } from "@repo/contracts/http/cursor";
import { adminEndpoints, catalogEndpoints } from "@repo/contracts/http/registry";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { paged } from "@/lib/api/paged";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { afterAdminWrite } from "@/lib/admin/admin-action.server";
import { audit } from "@/lib/audit";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { createLegend, revalidateLegendPages } from "@/lib/services/admin/legends";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

type Row = {
  id: bigint;
  referenceId: string;
  slug: string | null;
  name: string;
  era: string;
  eraKey: string | null;
  profilePhotoUrl: string | null;
  peakRating: number | null;
  nationality: string | null;
  shortDescription: string | null;
  playingStyle: string | null;
  birthYear: number | null;
  deathYear: number | null;
  achievements: unknown;
  famousGames: unknown;
  isActive: boolean;
  isVisible: boolean;
  createdAt: Date;
  updatedAt: Date;
  portraitSource: string | null;
  portraitLicence: string | null;
};

const ERA_KEYS: ReadonlySet<string> = new Set(["romantic", "classical", "soviet", "modern"]);

export const GET = route(catalogEndpoints.adminLegends, async (ctx) => {
  const { cursor, limit } = ctx.query;
  let after: Prisma.Sql = Prisma.empty;
  if (cursor) {
    const parts = decodeCursor<[string, string]>(cursor, 2);
    if (!parts || typeof parts[0] !== "string" || !/^\d+$/.test(String(parts[1]))) {
      throw new ApiError("validation_failed", { fields: { cursor: "invalid_cursor" } });
    }
    after = Prisma.sql`WHERE (name, id) > (${parts[0]}, ${BigInt(parts[1])})`;
  }
  const rows = await rawDb(prisma).$queryRaw<Row[]>(Prisma.sql`
    SELECT id, "referenceId", slug, name, era, "eraKey", "profilePhotoUrl", "peakRating", nationality, "shortDescription",
           "playingStyle", "birthYear", "deathYear", achievements, "famousGames", "isActive", "isVisible", "createdAt", "updatedAt",
           "portraitSource", "portraitLicence"
      FROM legends ${after} ORDER BY name, id LIMIT ${limit + 1}`);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > limit && last ? encodeCursor([last.name, last.id.toString()]) : null;
  return paged(
    page.map((r) => ({
      id: r.referenceId,
      referenceId: r.referenceId,
      slug: r.slug,
      name: r.name,
      era: r.era,
      eraKey: r.eraKey && ERA_KEYS.has(r.eraKey) ? (r.eraKey as "romantic" | "classical" | "soviet" | "modern") : null,
      profilePhotoUrl: r.profilePhotoUrl,
      peakRating: r.peakRating,
      nationality: r.nationality,
      shortDescription: r.shortDescription,
      playingStyle: r.playingStyle,
      birthYear: r.birthYear,
      deathYear: r.deathYear,
      achievements: r.achievements ?? null,
      famousGames: r.famousGames ?? null,
      isActive: r.isActive,
      isVisible: r.isVisible,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      portraitSource: r.portraitSource,
      portraitLicence: r.portraitLicence,
      version: r.updatedAt.getTime(),
    })),
    nextCursor,
  );
});

/** ADM-6b `POST /api/admin/legends` (phase-12 plan §7.3): 201 with the v3 editor row; 409 `name_taken`. */
export const POST = route({ ...adminEndpoints.legendsCreate, gate: adminV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const result = await prisma.$transaction(async (tx) => {
    const t = rawDb(tx);
    const write = await createLegend(t, ctx.body, ctx.now);
    await audit(t, {
      category: "CONTENT",
      action: "admin.legend_created",
      actorKind: "ADMIN",
      actorUserId: viewer.id,
      targetType: "legend",
      targetId: write.row.ref,
      requestId: ctx.requestId,
      meta: { name: write.row.name, fields: write.fields },
      at: ctx.now,
    });
    return write;
  });
  afterAdminWrite(ctx, { action: "admin.legend_created", entity: "legend", fields: result.fields, tags: result.tags });
  // In the handler (not after()): Next flushes a route handler's path revalidations with its response.
  await revalidateLegendPages(result.slug);
  return result.row;
});
