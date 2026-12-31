// The legacy /play pickers' read (`GET /api/legacy/pickers`, FIX-1): every active, visible legend and every active
// opening, in the shapes the legacy store and the admin tournament form used before P8. Two statements, kept in Next's
// Data Cache until an admin write or INT-R purges the `legends` / `openings` tag (no time-based revalidation, D8-17).
import "server-only";
import type { LegacyPickersData } from "@repo/contracts/http/catalog";
import { cachedData } from "@/lib/api/context";
import { prisma } from "@/lib/prisma";

export async function loadLegacyPickers(): Promise<LegacyPickersData> {
  const [legends, openings] = await Promise.all([
    prisma.legend.findMany({
      where: { isActive: true, isVisible: true },
      orderBy: { name: "asc" },
      select: { referenceId: true, name: true, era: true, profilePhotoUrl: true, shortDescription: true, playingStyle: true },
    }),
    prisma.opening.findMany({
      where: { isActive: true },
      orderBy: [{ eco: "asc" }, { name: "asc" }],
      select: { referenceId: true, eco: true, name: true },
    }),
  ]);
  return {
    legends: legends.map((l) => ({
      id: l.referenceId,
      name: l.name,
      era: l.era,
      profilePhotoUrl: l.profilePhotoUrl,
      description: l.shortDescription,
      playingStyle: l.playingStyle,
    })),
    openings: openings.map((o) => ({ id: o.referenceId, eco: o.eco, name: o.name })),
  };
}

export function legacyPickers(): Promise<LegacyPickersData> {
  return cachedData(loadLegacyPickers, ["legacy-pickers:v1"], { tags: ["legends", "openings"], revalidate: false })();
}
