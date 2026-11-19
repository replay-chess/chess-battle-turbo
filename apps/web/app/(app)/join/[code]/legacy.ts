// The legacy friend invite behind a `/join/<cuid>` link (phase-09 plan §7.6): its status only, by `games_referenceId_key`
// (one statement, server-only). Used by the layout's redirects and the page's choice between the legacy join component
// (flag off, or a game still waiting with the flag off) and the "older version" unavailable card.
import "server-only";
import { cache } from "react";
import { Prisma } from "@repo/db";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export type LegacyJoinGame = { status: string };

export const legacyJoinGame = cache(async (ref: string): Promise<LegacyJoinGame | null> => {
  const rows = await rawDb(prisma).$queryRaw<LegacyJoinGame[]>(
    Prisma.sql`SELECT status::text AS status FROM games WHERE "referenceId" = ${ref}`,
  );
  return rows[0] ?? null;
});
