// ADM-6 (GET half) `GET /api/admin/legends?cursor&limit` (phase-08 plan §7.4): every legend — hidden ones included —
// with the columns today's admin pages read, so CAT-1 could go slim. Keyset by name then id. Admin only, `no-store`.
// P12 adds POST/PATCH/DELETE.
import { decodeCursor, encodeCursor } from "@repo/contracts/http/cursor";
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { paged } from "@/lib/api/paged";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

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
           "playingStyle", "birthYear", "deathYear", achievements, "famousGames", "isActive", "isVisible", "createdAt", "updatedAt"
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
    })),
    nextCursor,
  );
});
