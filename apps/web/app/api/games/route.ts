// POST /api/games (phase-02 plan §7.1.1): creates a bot game; replaces POST /api/chess/create-ai-game.
// Member only (402 otherwise, route()); `Idempotency-Key` (UUID v4) required: a replay answers the stored 201 with
// `Idempotent-Replayed: true`, the same key with another body is 422 idempotency_key_reused, and a request still
// running is 409 in_flight (retryAfterSec 2). A key whose game has ENDED is never replayed (fix-r5 F1, staging
// 2026-12-16 N1: Play the Bot reopened the finished game): it can only be a new press with a stale key, so the game is
// created. Rate limit `create-game` 20 / 10 min (registry). Body ≤ 4 KB.
import { gamesEndpoints } from "@repo/contracts/http/registry";
import { captureGameServerEvent } from "@/lib/analytics/server-events";
import {
  IDEMPOTENCY_REPLAYED_HEADER,
  readIdempotencyKey,
  requestHash,
  withIdempotency,
} from "@/lib/api/idempotency";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { createBotGame } from "@/lib/games/create-bot-game.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { getFlags } from "@/lib/flags";

export const dynamic = "force-dynamic";

/** Statuses of a game that can still be played (a replay of its creation is still the same intent). */
const OPEN_GAME = new Set(["WAITING_FOR_OPPONENT", "IN_PROGRESS"]);

/** One indexed read, on the replay path only. */
async function gameStillOpen(ref: string): Promise<boolean> {
  const row = await prisma.game.findUnique({ where: { referenceId: ref }, select: { status: true } });
  return !!row && OPEN_GAME.has(row.status);
}

export const POST = route(gamesEndpoints.create, async (ctx) => {
  const viewer = ctx.viewer!;
  const key = readIdempotencyKey(ctx.req.headers, { required: true })!;
  const out = await withIdempotency(
    rawDb(prisma),
    { userId: viewer.id, key, route: gamesEndpoints.create.id, hash: requestHash(ctx.body), now: ctx.now },
    async () => {
      // The member's displayed rating on the game (fix-b, staging m15): P9's pool rating while play-hub-v3 is on (the
      // shell's and the hub's number), the legacy Chess.com profile rating while it is off.
      const poolRatings = (await getFlags(viewer))["play-hub-v3"] === true ? (viewer.ratings ?? null) : null;
      const { snapshot, botElo, color, legendEvent } = await createBotGame(prisma, viewer, ctx.body, ctx.now, Math.random, poolRatings);
      // Telemetry (plan §10.1) only for a fresh create, never for an idempotent replay.
      ctx.after(() =>
        captureGameServerEvent(
          "bot_game_started",
          {
            elo: botElo,
            color,
            start_kind: ctx.body.parentGameRef ? "parent" : ctx.body.start.kind,
            reason: ctx.body.reason,
            // P8 (phase-08 §10.1): a legend practice create adds mode, slug, series_no, entry, study_s.
            ...(legendEvent ?? {}),
          },
          viewer.ref,
        ),
      );
      return { status: 201, body: { game: snapshot } };
    },
    { replayable: (body) => gameStillOpen(body.game.ref) },
  );
  return respondWith(out.body, {
    status: 201,
    location: `/game/${out.body.game.ref}`,
    ...(out.replayed ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } } : {}),
  });
});
