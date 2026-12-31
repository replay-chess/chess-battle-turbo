// The v3 legend editor rows (phase-12 plan §4.12, §5.7, §7.3 ADM-6/7): every legend (≤ 100, filtered on the client),
// each with its position count (archived positions left out) and its `version` (`updatedAt` epoch ms, the If-Match
// value). Bio = `shortDescription` (≤ 500), style = `playingStyle`. A URL column that is not an absolute http(s) URL
// reads null (legacy rows hold relative paths); an unknown licence string reads null (the editor asks for one).
import "server-only";
import { PORTRAIT_LICENCES, type AdminLegendRow, type PortraitLicence } from "@repo/contracts/http/admin";
import { Prisma } from "@repo/db";

type Db = { $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T> };

export type LegendDbRow = {
  id: bigint;
  ref: string;
  slug: string | null;
  name: string;
  era: string;
  playingStyle: string | null;
  shortDescription: string | null;
  profilePhotoUrl: string | null;
  portraitSource: string | null;
  portraitLicence: string | null;
  deathYear: number | null;
  isVisible: boolean;
  updatedAt: Date;
  positions: number;
};

export const ADMIN_LEGENDS_MAX = 100;

export const LEGEND_SELECT = Prisma.sql`
  SELECT l.id, l."referenceId" AS ref, l.slug, l.name, l.era, l."playingStyle", l."shortDescription", l."profilePhotoUrl",
         l."portraitSource", l."portraitLicence", l."deathYear", l."isVisible", l."updatedAt",
         (SELECT count(*) FROM chess_positions p
           WHERE (p."whitePlayerId" = l.id OR p."blackPlayerId" = l.id) AND p.status <> 'ARCHIVED')::int AS positions
    FROM legends l`;

const clip = (s: string | null, max: number) => (s === null ? null : s.length > max ? s.slice(0, max) : s);

function absoluteUrl(value: string | null, max: number): string | null {
  if (!value || value.length > max) return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:" ? value : null;
  } catch {
    return null;
  }
}

function licenceOf(value: string | null): PortraitLicence | null {
  return value && (PORTRAIT_LICENCES as readonly string[]).includes(value) ? (value as PortraitLicence) : null;
}

export function toAdminLegendRow(r: LegendDbRow): AdminLegendRow {
  return {
    ref: r.ref,
    slug: r.slug,
    name: clip(r.name, 80)!,
    era: clip(r.era, 40)!,
    style: clip(r.playingStyle, 60),
    bio: clip(r.shortDescription ?? "", 500)!,
    positions: Number(r.positions),
    profilePhotoUrl: absoluteUrl(r.profilePhotoUrl, 500),
    portraitSource: absoluteUrl(r.portraitSource, 300),
    portraitLicence: licenceOf(r.portraitLicence),
    living: r.deathYear === null,
    isVisible: r.isVisible,
    version: r.updatedAt.getTime(),
  };
}

/** `listAdminLegends()` (§5.7): the whole set, by name. */
export async function listAdminLegends(db: Db): Promise<AdminLegendRow[]> {
  const rows = await db.$queryRaw<LegendDbRow[]>(Prisma.sql`${LEGEND_SELECT} ORDER BY l.name, l.id LIMIT ${ADMIN_LEGENDS_MAX}`);
  return rows.map(toAdminLegendRow);
}

export async function getAdminLegendRow(db: Db, ref: string): Promise<LegendDbRow | null> {
  const rows = await db.$queryRaw<LegendDbRow[]>(Prisma.sql`${LEGEND_SELECT} WHERE l."referenceId" = ${ref}`);
  return rows[0] ?? null;
}
