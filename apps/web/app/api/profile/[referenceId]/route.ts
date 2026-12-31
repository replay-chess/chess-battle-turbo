// ALIAS `GET /api/profile/{referenceId}` (phase-10 plan §3.2, §7.1 "ALIAS"): with `account-v3` on (for anon: the route
// reads no session) it resolves the ref to the username and answers PLY-1's public body with `Deprecation: true`, CDN
// cached under `player:{usernameKey}` like PLY-1; P13 deletes it. With the flag off it is today's legacy route,
// unchanged (`legacyProfileGet` below, served `private, no-store`), so the legacy profile page keeps working.
import { NextRequest, NextResponse } from "next/server";
import { playerCacheTag } from "@repo/contracts/http/players";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { getPublicPlayer } from "@/lib/data/players";
import { gameOpponentName } from "@/lib/games/legend-opponent";
import { rawDb } from "@/lib/games/snapshot.server";
import { accountV3For } from "@/lib/services/profile";
import { prisma } from "../../../../lib/prisma";
import { ValidationError } from "@/lib/errors/validation-error";
import { logger } from "@/lib/logger";
import { legacyReplayRatings } from "@/lib/profile/legacy-ratings";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(accountEndpoints.profileAlias, async (ctx) => {
  if (!(await accountV3For(null))) {
    const legacy = await legacyProfileGet(ctx.req, { params: Promise.resolve({ referenceId: ctx.params.referenceId }) });
    legacy.headers.set("Cache-Control", "private, no-store");
    return legacy;
  }
  const db = rawDb(prisma);
  const rows = await db.$queryRaw<{ usernameKey: string | null }[]>(
    Prisma.sql`SELECT "usernameKey" FROM users WHERE "referenceId" = ${ctx.params.referenceId} AND "isActive" LIMIT 1`,
  );
  const key = rows[0]?.usernameKey;
  if (!key) throw new ApiError("not_found", { message: "No player with that profile." });
  ctx.cacheTags(playerCacheTag(key));
  const result = await getPublicPlayer(db, key, ctx.now);
  if (result.kind !== "found") throw new ApiError("not_found", { message: "No player with that profile." });
  return respondWith(result.body, { headers: { Deprecation: "true", Link: `</api/players/${result.body.player.username}>; rel="successor-version"` } });
});

const GAME_PLAYER_SELECT = {
  referenceId: true,
  name: true,
  profilePictureUrl: true,
  code: true,
} as const;

async function legacyProfileGet(
  request: NextRequest,
  { params }: { params: Promise<{ referenceId: string }> }
) {
  try {
    const { referenceId } = await params;

    if (!referenceId) {
      throw new ValidationError("User reference ID is required", 400);
    }

    // Fetch user with stats and chess.com profile
    const user = await prisma.user.findUnique({
      where: { referenceId },
      include: {
        stats: true,
        chessComProfile: true,
        // fix-r6: the ReplayChess ratings by the sidebar's rule (the rows, else the seed from the links / onboarding).
        ratings: { select: { pool: true, rating: true, rd: true, volatility: true, games: true, peak: true, seededFrom: true, updatedAt: true } },
        linkedAccounts: { select: { provider: true, ratings: true } },
      },
    });

    if (!user) {
      throw new ValidationError("User not found", 404);
    }

    if (!user.isActive) {
      throw new ValidationError("User profile is not available", 400);
    }

    // Fetch last 20 completed games where user is creator OR opponent
    const recentGames = await prisma.game.findMany({
      where: {
        status: "COMPLETED",
        source: "REPLAY", // P4: imported games are COMPLETED with creatorId = the importer; the legacy profile lists played games only
        OR: [{ creatorId: user.id }, { opponentId: user.id }],
      },
      orderBy: { completedAt: "desc" },
      take: 20,
      select: {
        referenceId: true,
        result: true,
        initialTimeSeconds: true,
        incrementSeconds: true,
        completedAt: true,
        creatorId: true,
        opponentId: true,
        winnerId: true,
        creator: { select: GAME_PLAYER_SELECT },
        opponent: { select: GAME_PLAYER_SELECT },
        // fix-r10 item 2: the one opponent-name rule (gameOpponentName): a legend game names the legend's opponent, an
        // engine game "Engine <elo>", not the bot account's own name ("Chess Bot").
        mode: true,
        botElo: true,
        meta: true,
        players: { where: { userId: user.id }, select: { color: true, opponentName: true } },
      },
    });

    // Calculate win rate
    const winRate =
      user.stats && user.stats.totalGamesPlayed > 0
        ? (user.stats.gamesWon / user.stats.totalGamesPlayed) * 100
        : 0;

    // Transform games from profile user's perspective
    const games = recentGames.map((game) => {
      const isCreator = game.creatorId === user.id;
      const opponent = isCreator ? game.opponent : game.creator;

      let outcome: "win" | "loss" | "draw";
      if (game.result === "DRAW") {
        outcome = "draw";
      } else if (game.winnerId === user.id) {
        outcome = "win";
      } else {
        outcome = "loss";
      }

      const engine = game.mode === "BOT" || game.mode === "LEGEND_BOT";
      const me = game.players[0];
      const position = (game.meta as { position?: { name?: unknown } } | null)?.position;
      const name = gameOpponentName({
        mode: game.mode,
        positionTitle: typeof position?.name === "string" ? position.name : null,
        color: me?.color === "b" ? "b" : me?.color === "w" ? "w" : null,
        opponentName: opponent?.name ?? me?.opponentName ?? "",
        botElo: game.botElo,
      });

      return {
        referenceId: game.referenceId,
        // An engine or legend game's opponent is not the bot account: its name by the rule, no picture, no profile link.
        opponent: engine
          ? { name, profilePictureUrl: null, code: null }
          : opponent
            ? {
                name: opponent.name,
                profilePictureUrl: opponent.profilePictureUrl,
                code: opponent.code,
              }
            : null,
        outcome,
        result: game.result,
        timeControl: `${Math.floor(game.initialTimeSeconds / 60)}+${game.incrementSeconds}`,
        completedAt: game.completedAt,
      };
    });

    return NextResponse.json(
      {
        success: true,
        data: {
          user: {
            referenceId: user.referenceId,
            code: user.code,
            name: user.name,
            profilePictureUrl: user.profilePictureUrl,
            createdAt: user.createdAt,
          },
          stats: user.stats
            ? {
                totalGamesPlayed: user.stats.totalGamesPlayed,
                gamesWon: user.stats.gamesWon,
                gamesLost: user.stats.gamesLost,
                gamesDrawn: user.stats.gamesDrawn,
                winRate: parseFloat(winRate.toFixed(1)),
                currentWinStreak: user.stats.currentWinStreak,
                longestWinStreak: user.stats.longestWinStreak,
                averageGameDuration: user.stats.averageGameDuration,
                lastPlayedAt: user.stats.lastPlayedAt,
              }
            : null,
          replayRatings: legacyReplayRatings({
            gameRatings: user.ratings.map((r) => ({ ...r, pool: String(r.pool), updatedAt: r.updatedAt.toISOString() })),
            linkedAccounts: user.linkedAccounts.map((l) => ({ provider: String(l.provider), ratings: l.ratings })),
            initialRating: user.initialRating,
            ratingBand: user.ratingBand,
          }),
          chessComProfile: user.chessComProfile
            ? {
                chessComHandle: user.chessComProfile.chessComHandle,
                rapidRating: user.chessComProfile.rapidRating,
                rapidBestRating: user.chessComProfile.rapidBestRating,
                blitzRating: user.chessComProfile.blitzRating,
                blitzBestRating: user.chessComProfile.blitzBestRating,
                bulletRating: user.chessComProfile.bulletRating,
                bulletBestRating: user.chessComProfile.bulletBestRating,
                dailyRating: user.chessComProfile.dailyRating,
                dailyBestRating: user.chessComProfile.dailyBestRating,
                lastSyncedAt: user.chessComProfile.lastSyncedAt,
              }
            : null,
          games,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json(
        {
          error: error.message,
          ...(error.details && { details: error.details }),
        },
        { status: error.statusCode }
      );
    }

    logger.error("Error fetching profile", error);
    return NextResponse.json(
      {
        error: "Failed to fetch profile",
      },
      { status: 500 }
    );
  }
}
