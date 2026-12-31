import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AlreadyInGameError, createMatchRequest } from "@/lib/services/matchmaking";
import { alreadyInGameBody } from "@/lib/play/live-game";
import { requireSubscribedUser } from "@/lib/auth/require-subscription";
import { logger } from "@/lib/logger";
import { legacyMaintenanceResponse } from "@/lib/api/maintenance";

const createMatchRequestSchema = z.object({
  legendReferenceId: z.string().nullable().optional(),
  openingReferenceId: z.string().nullable().optional(),
  initialTimeSeconds: z
    .number()
    .int()
    .positive("Initial time must be greater than 0"),
  incrementSeconds: z
    .number()
    .int()
    .min(0, "Increment seconds must be 0 or greater"),
});

export async function POST(request: NextRequest) {
  // P11 (phase-11 plan §7.3, D10): no new pairing during an `online`/`all` maintenance window → 503 maintenance.
  const down = await legacyMaintenanceResponse(request, "/api/matchmaking/create-match-request");
  if (down) return down;
  try {
    const gate = await requireSubscribedUser(request);
    if (gate.response) return gate.response;
    const user = gate.user;

    const body = await request.json();
    const validatedData = createMatchRequestSchema.parse(body);

    logger.info(`POST /api/matchmaking/create-match-request - user ${user.referenceId}, time ${validatedData.initialTimeSeconds}+${validatedData.incrementSeconds}`);

    const result = await createMatchRequest({
      userReferenceId: user.referenceId,
      legendReferenceId: validatedData.legendReferenceId,
      openingReferenceId: validatedData.openingReferenceId,
      initialTimeSeconds: validatedData.initialTimeSeconds,
      incrementSeconds: validatedData.incrementSeconds,
    });

    logger.info(`Match request created for user ${user.referenceId}`);

    return NextResponse.json(
      {
        success: true,
        data: result,
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: "Validation failed",
          details: error.issues.map((err) => ({
            field: err.path.join("."),
            message: err.message,
          })),
        },
        { status: 400 }
      );
    }

    if (error instanceof AlreadyInGameError) {
      // One live game per player (fix-b, staging M7): the member is playing a human game; the client offers it back.
      return NextResponse.json({ success: false, ...alreadyInGameBody(error.gameRef) }, { status: 409 });
    }

    if (error instanceof Error) {
      // Handle specific error messages
      if (error.message === "User not found") {
        return NextResponse.json(
          { success: false, error: error.message },
          { status: 404 }
        );
      }
      if (error.message === "User already has an active queue entry") {
        return NextResponse.json(
          { success: false, error: error.message },
          { status: 409 }
        );
      }
    }

    logger.error(`POST /api/matchmaking/create-match-request failed: ${error instanceof Error ? error.message : "Unknown error"}`, error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to create match request",
      },
      { status: 500 }
    );
  }
}
