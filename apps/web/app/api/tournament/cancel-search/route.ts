import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { legacyAccessOf, legacyRefusal } from "@/lib/services/tournament/legacy-guard";
import { resolveUser } from "@/lib/auth/resolve-user";
import { logger } from "@/lib/logger";

const cancelSchema = z.object({
  tournamentReferenceId: z.string().min(1),
});

export async function POST(request: NextRequest) {
  try {
    const dbUser = await resolveUser(request);
    if (!dbUser) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const data = cancelSchema.parse(body);

    const tournament = await prisma.tournament.findUnique({
      where: { referenceId: data.tournamentReferenceId },
    });

    if (!tournament) {
      return NextResponse.json({ error: "Tournament not found" }, { status: 404 });
    }

    // P12 (verify-1 S1, lib/services/tournament/legacy-guard.ts): an invite-only row is not found here, and a v3 arena
    // (slug set) is read-only to the legacy routes: its engine owns joins, pairing, counters and the finalize.
    const refused = legacyRefusal(legacyAccessOf(tournament), true);
    if (refused) return NextResponse.json(refused.body, { status: refused.status });

    await prisma.tournamentParticipant.updateMany({
      where: {
        tournamentId: tournament.id,
        userId: dbUser.id,
        isSearching: true,
      },
      data: { isSearching: false, searchingSince: null },
    });

    return NextResponse.json({ success: true, message: "Search cancelled" });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Validation failed", details: error.issues },
        { status: 400 }
      );
    }
    // fix-r27: the failure was swallowed (a 500 with nothing in the logs or Sentry).
    logger.error("legacy.tournament_cancel_search_failed", error, { route: "legacy.tournament.cancel_search" });
    return NextResponse.json(
      { error: "Failed to cancel search" },
      { status: 500 }
    );
  }
}
