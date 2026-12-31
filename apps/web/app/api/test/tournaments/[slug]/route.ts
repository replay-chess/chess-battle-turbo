// TH-2 `DELETE /api/test/tournaments/{slug}` (phase-12 plan §7.12, test hook `test-tournament-delete`): deletes a
// tournament an E2E spec created, with its games (by tournament id; their game_players rows cascade), its start
// reminders, its positions and participants (cascade). Only with testHooksEnabled() (APP_ENV dev|test AND
// ALLOW_TEST_HOOKS=1) and `x-e2e-token` = E2E_TEST_TOKEN (timing-safe); 404 otherwise, and always 404 in production
// (prod-guard.spec.ts). Replaces the legacy `DELETE /api/tournament/[ref]` cleanup (AA F-25). Not a route() handler.
import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/lib/auth/error-response";
import { tokenMatchesSecret } from "@/lib/auth/secrets";
import { testHooksEnabled } from "@/lib/env-server";

export const dynamic = "force-dynamic";

export async function DELETE(req: NextRequest, rc: { params: Promise<{ slug: string }> }): Promise<NextResponse> {
  if (!testHooksEnabled() || !tokenMatchesSecret(req.headers.get("x-e2e-token"), process.env.E2E_TEST_TOKEN)) {
    return errorResponse("not_found", "Not found.");
  }
  const { slug } = await rc.params;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 100) return errorResponse("not_found", "Not found.");
  const [{ Prisma }, { prisma }, { rawDb }, { purgeTournament }, { pushSchedule }] = await Promise.all([
    import("@repo/db"),
    import("@/lib/prisma"),
    import("@/lib/games/snapshot.server"),
    import("@/lib/data/tournaments"),
    import("@/lib/realtime/tournament-schedule"),
  ]);
  const deleted = await prisma.$transaction(async (tx) => {
    const db = rawDb(tx);
    const rows = await db.$queryRaw<{ id: bigint; ref: string }[]>(
      Prisma.sql`SELECT id, "referenceId" AS ref FROM tournaments WHERE slug = ${slug} FOR UPDATE`,
    );
    const t = rows[0];
    if (!t) return null;
    const games = await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE "tournamentId" = ${t.id}::bigint`);
    await db.$executeRaw(Prisma.sql`DELETE FROM notifications WHERE "dedupeKey" LIKE ${`tstart:${t.ref}:%`}`);
    await db.$executeRaw(Prisma.sql`DELETE FROM tournaments WHERE id = ${t.id}::bigint`);
    return { games };
  });
  if (!deleted) return errorResponse("not_found", "Not found.");
  await pushSchedule({ slugs: [], removed: [{ slug, reason: "cancelled" }], now: new Date() });
  await purgeTournament(slug, ["list", "detail", "standings", "schedule"]);
  return NextResponse.json({ data: { slug, games: deleted.games } }, { headers: { "cache-control": "no-store" } });
}
